import { randomUUID } from "node:crypto";

import { z } from "zod";

import { createProviderSession } from "../shared/provider-session";
import {
  jsonArgumentKey,
  namedRow,
  UNIQUE_VALUES,
} from "./foreign-id-arguments";
import { JSON_ARGUMENTS } from "./foreign-id-json";
import { seededRow } from "./foreign-id-organizations";
import {
  RECEIVING_CALL_SETUP,
  RECEIVING_CROSS_ORGANIZATION,
  RECEIVING_JSON_ARGUMENTS,
  RECEIVING_NAMED_ROWS,
  RECEIVING_SCALARS,
  RECEIVING_TENANT_ANCHORED,
  RECEIVING_UNTENANTED_WRITES,
  releaseKeptMail,
} from "./foreign-id-receiving";
import {
  nameReversalRows,
  REVERSAL_CALL_SETUPS,
  REVERSAL_JSON_ARGUMENTS,
  REVERSAL_NAMED_ROWS,
} from "./foreign-id-reversals";
import {
  ensureWatchedTempTable,
  fingerprint,
  ghostOf,
  marksIn,
  readCounters,
  readCounterTotal,
} from "./foreign-id-sweep";

import type { Parameter, Routine } from "./foreign-id-arguments";
import type { Organization } from "./foreign-id-organizations";
import type { Sweep } from "./foreign-id-sweep";
import type { Json } from "@asym/database/types";
import type pg from "pg";

type WorkerDesignedWrite = { tables: string[]; reason: string };

type WorkerJsonArgument =
  | { names: (organization: Organization) => Json }
  | { namesNoRow: string; value: Json };

const workerRoutineRow = z.object({
  schema: z.string(),
  name: z.string(),
  signature: z.string(),
  parameters: z.array(
    z.object({ name: z.string(), type: z.string(), optional: z.boolean() }),
  ),
});

const textRow = z.object({ text: z.string().nullable() });

export type WorkerRoutine = z.infer<typeof workerRoutineRow>;

export async function executableByServiceOnly(db: pg.Client) {
  const { rows } = await db.query(
    `SELECT n.nspname AS schema, p.proname AS name,
            n.nspname || '.' || p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')' AS signature,
            COALESCE((SELECT jsonb_agg(jsonb_build_object(
                        'name', p.proargnames[i],
                        'type', pg_catalog.format_type(p.proargtypes[i - 1], NULL),
                        'optional', i > p.pronargs - p.pronargdefaults) ORDER BY i)
                        FROM generate_series(1, p.pronargs) AS i), '[]') AS parameters
       FROM pg_catalog.pg_proc AS p
       JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
      WHERE pg_catalog.has_schema_privilege('service_role', n.oid, 'USAGE')
        AND pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
        AND NOT (
          pg_catalog.has_schema_privilege('authenticated', n.oid, 'USAGE')
          AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
        )
        AND NOT (
          pg_catalog.has_schema_privilege('anon', n.oid, 'USAGE')
          AND pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
        )
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND p.prokind = 'f'
        AND p.prorettype <> 'trigger'::regtype
      ORDER BY n.nspname COLLATE "C", p.proname COLLATE "C", p.oid`,
  );

  return z.array(workerRoutineRow).parse(rows);
}

export type CrossOrganizationEntry = {
  touches: string;
  whyCallerCannotChoose: string;
  allowedUuidOrTenantArgs?: readonly string[];
};

export const CROSS_ORGANIZATION_BY_DESIGN = new Map<
  string,
  CrossOrganizationEntry
>(
  Object.entries({
    ...RECEIVING_CROSS_ORGANIZATION,
    "platform.health()": {
      touches:
        "Reads platform.migration_heads and supabase_migrations.schema_migrations; touches no organization rows",
      whyCallerCannotChoose: "Takes no arguments",
    },
    "public.platform_health()": {
      touches: "Delegates to platform.health(); touches no organization rows",
      whyCallerCannotChoose: "Takes no arguments",
    },
    "public.auto_post_due_work(integer, uuid[])": {
      touches:
        "Reads eligible unposted public.staged_gifts, public.donations, public.tenants, and payment tables across all active organizations",
      whyCallerCannotChoose:
        "Takes only p_limit and fairness-turn array p_tried (staged_gifts.id[]); scans all active organizations in turn order and cannot filter to a caller-chosen organization",
      allowedUuidOrTenantArgs: ["p_tried"],
    },
    "public.claim_identity_obligations(text[], integer, uuid)": {
      touches:
        "Leases due identity cleanup across organizations or a single outstanding obligation for immediate recovery.",
      whyCallerCannotChoose:
        "The recovery scan takes the next due rows. An immediate attempt uses the ID returned by a closure, lock or erasure command and derives the scope and target from that row.",
      allowedUuidOrTenantArgs: ["p_id"],
    },
    "public.identity_obligation_health()": {
      touches:
        "Counts open identity cleanup by kind and reports the oldest time and most attempts across organizations.",
      whyCallerCannotChoose: "Takes no arguments.",
    },
    "public.retry_identity_stops(integer)": {
      touches:
        "Finds active commitments for erased donors and processes due gift stops across organizations.",
      whyCallerCannotChoose:
        "Takes only a batch size. The erasure and the gift identify the organization.",
    },
    "public.claim_import_chunk(text)": {
      touches:
        "Reads tenant_guard.import_batch_anchors and claims the next due chunk across all organizations for p_phase",
      whyCallerCannotChoose:
        "Takes only p_phase ('validate', 'apply', or 'reverse'); claims the earliest due chunk globally with no organization or batch argument",
    },
    "public.claim_import_purge()": {
      touches:
        "Reads tenant_guard.import_purge_mode, tenant_guard.import_purge_due, and tenant_guard.import_batch_anchors and claims the next expired import across all organizations",
      whyCallerCannotChoose: "Takes no arguments",
    },
    "public.crm_duplicate_scans_due(integer)": {
      touches:
        "Upserts and updates private.crm_duplicate_scans for active public.tenants with public.donors and returns up to p_limit opaque scan IDs across all active organizations",
      whyCallerCannotChoose:
        "Takes only p_limit (integer); orders due organizations globally by last_offered_at, last_finished_at, id with no organization or row argument",
    },
    "public.claim_media_generation_purges(uuid, integer, uuid)": {
      touches:
        "Reads public.media_storage_generations and public.media_assets and inserts public.media_purge_claims across all organizations for purge-eligible generations",
      whyCallerCannotChoose:
        "p_fencing_token names an untenanted public.media_purge_runs row; p_disposable_tenant_id raises 42501 media_purge_disposable_scope_refused whenever private.is_disposable_environment() is false",
      allowedUuidOrTenantArgs: ["p_fencing_token", "p_disposable_tenant_id"],
    },
    "public.claim_media_staging_sweeps(uuid, integer, uuid)": {
      touches:
        "Reads public.media_assets and inserts public.media_purge_claims across all organizations for expired staging objects",
      whyCallerCannotChoose:
        "p_fencing_token names an untenanted public.media_purge_runs row; p_disposable_tenant_id raises 42501 media_purge_disposable_scope_refused whenever private.is_disposable_environment() is false",
      allowedUuidOrTenantArgs: ["p_fencing_token", "p_disposable_tenant_id"],
    },
    "public.delete_expired_check_in_drafts()": {
      touches:
        "Deletes up to 100 expired rows per call from private.check_in_drafts (kept_until <= statement_timestamp()) and private.check_in_draft_operations (expires_at <= statement_timestamp()) across all organizations and returns only the removed count",
      whyCallerCannotChoose: "Takes no arguments",
    },
    "public.due_eve_launch_canaries(integer)": {
      touches:
        "Reads active public.eve_launch_records whose canary_deadline <= now() across all organizations",
      whyCallerCannotChoose:
        "Takes only p_limit (integer); orders globally by canary_deadline, id with no organization or row argument",
    },
    "public.due_eve_notification_records(integer)": {
      touches:
        "Reads due public.eve_notification_records joined to enabled, unpaused public.eve_notification_channel_configs across all organizations",
      whyCallerCannotChoose:
        "Takes only p_limit (integer); schedules across all organizations in fair per-tenant turn order with no organization or row argument",
    },
    "public.due_file_cleanup(integer)": {
      touches:
        "Reads due rows from tenant_guard.file_cleanup_anchors across all organizations",
      whyCallerCannotChoose:
        "Takes only p_limit (integer); schedules across all organizations in fair per-tenant turn order with no organization or row argument",
    },
    "public.expire_eve_launch_canaries()": {
      touches:
        "Updates global public.eve_governance_state, rolls back one timed-out public.eve_launch_records row, and inserts one public.eve_audit_events row for that launch's organization",
      whyCallerCannotChoose:
        "Takes no arguments; selects the oldest active timed-out launch across all organizations",
    },
    "public.expire_eve_unowned_retention_records(integer)": {
      touches:
        "Deletes expired public.eve_audit_events and public.eve_run_summaries rows strictly where tenant_id IS NULL; touches no organization's rows",
      whyCallerCannotChoose:
        "Takes only p_limit (integer) and filters tenant_id IS NULL",
    },
    "public.due_field_account_integrity_checks(integer)": {
      touches:
        "Lists due legal entities and currencies from tenant_guard.field_account_integrity_anchors in per-tenant turn order",
      whyCallerCannotChoose:
        "The only input is p_limit, a count. The queue chooses the scopes.",
    },
    "public.due_field_account_gifts(integer)": {
      touches:
        "Reads tenant_guard.field_account_due_gifts (backed by private.field_account_due_work, private.field_account_gift_work and private.field_support_sources) across all organizations and returns up to p_limit due posted_gift_id values in fair per-tenant turn order",
      whyCallerCannotChoose:
        "Takes only p_limit (integer); has no organization or row argument",
    },
    "public.expired_eve_launch_manifests(integer)": {
      touches:
        "Reads expired public.eve_launch_manifests without an active public.eve_retention_holds row across all organizations",
      whyCallerCannotChoose:
        "Takes only p_limit (integer); returns oldest expired manifests globally with no organization or row argument",
    },
    "public.expired_eve_notification_records(integer)": {
      touches:
        "Reads expired public.eve_notification_records without an active public.eve_retention_holds row across all organizations",
      whyCallerCannotChoose:
        "Takes only p_limit (integer); returns expired notifications in fair turn order across all organizations with no organization or row argument",
    },
    "public.expired_eve_replay_artifacts(integer)": {
      touches:
        "Reads expired public.eve_replay_artifacts without an active public.eve_retention_holds row across all organizations",
      whyCallerCannotChoose:
        "Takes only p_limit (integer); returns expired artifacts in fair turn order across all organizations with no organization or row argument",
    },
    "public.expired_eve_retention_records(integer)": {
      touches:
        "Reads expired public.eve_audit_events and public.eve_run_summaries (tenant_id IS NOT NULL) without active holds or launch references across all organizations",
      whyCallerCannotChoose:
        "Takes only p_limit (integer); returns expired rows in fair turn order across all organizations with no organization or row argument",
    },
    "public.fail_abandoned_media_uploads(uuid, integer, uuid)": {
      touches:
        "Updates abandoned uploading or orphaned public.media_assets and detached public.donor_avatar_uploads across all organizations",
      whyCallerCannotChoose:
        "p_fencing_token names an untenanted public.media_purge_runs row; p_disposable_tenant_id raises 42501 media_purge_disposable_scope_refused whenever private.is_disposable_environment() is false",
      allowedUuidOrTenantArgs: ["p_fencing_token", "p_disposable_tenant_id"],
    },
    "public.finish_media_purge_run(uuid, text, jsonb, text)": {
      touches:
        "Updates only the untenanted public.media_purge_runs row matching p_fencing_token; touches no organization rows",
      whyCallerCannotChoose:
        "Operates exclusively on global public.media_purge_runs, which carries no tenant_id",
      allowedUuidOrTenantArgs: ["p_fencing_token"],
    },
    "public.gift_receipt_file_claim(integer)": {
      touches:
        "Delegates to public.gift_receipt_file_claim(p_limit, 1) to claim due public.gift_receipt_files across all organizations",
      whyCallerCannotChoose: "Takes only p_limit (integer)",
    },
    "public.gift_receipt_file_claim(integer, integer)": {
      touches:
        "Delegates to public.gift_receipt_file_claim(p_limit, p_max_template, '{}') to claim due public.gift_receipt_files across all organizations",
      whyCallerCannotChoose: "Takes only p_limit and p_max_template (integers)",
    },
    "public.gift_receipt_file_claim(integer, integer, uuid[])": {
      touches:
        "Inserts/updates due public.gift_receipt_files and reads public.gift_receipt_facts and public.funds across all organizations",
      whyCallerCannotChoose:
        "Takes p_limit, p_max_template, and fairness-turn array p_claimed (gift_receipt_files.id[]); claims due receipt files across all organizations and cannot filter to a caller-chosen organization",
      allowedUuidOrTenantArgs: ["p_claimed"],
    },
    "public.gift_receipt_file_hold()": {
      touches:
        "Runs receipt reissue/release helpers and updates pending public.gift_receipt_files across all organizations",
      whyCallerCannotChoose: "Takes no arguments",
    },
    "public.list_due_eve_engineering_monitors(timestamp with time zone, integer)":
      {
        touches:
          "Reads enabled, unpaused public.eve_engineering_monitor_configs due by p_now across all organizations",
        whyCallerCannotChoose:
          "Takes only p_now (timestamp) and p_limit (integer); has no organization or row argument",
      },
    "public.list_given_up_import_starts(integer)": {
      touches:
        "Reads dead-letter public.workflow_dispatch_requests for import chunk 1 across all organizations",
      whyCallerCannotChoose:
        "Takes only p_limit (integer); selects at most one dead-letter import start request per organization in random order with no organization or row argument",
    },
    "public.mail_delivery_sweep(integer, text, text)": {
      touches:
        "Expires stale public.email_send_logs, purges 90-day-old private.mail_event_holds, and returns due mail records/reissues/targets across all organizations",
      whyCallerCannotChoose:
        "Takes only p_limit (integer), p_purpose (kind text), and p_source_kind (kind text); scans all organizations with no organization or row argument",
    },
    "public.mail_frozen_due(integer, text, text, text, text[])": {
      touches:
        "Reads private.mail_frozen_messages, public.email_send_logs, and public.tenant_email_settings across all organizations and returns up to p_limit record and organization IDs",
      whyCallerCannotChoose:
        "Takes only p_limit (integer), p_purpose, p_source_kind, p_environment, and p_key_ids (process encryption key labels, not organization or record IDs); scans due frozen mail across all organizations in fair per-tenant turn order with no organization or row argument",
      allowedUuidOrTenantArgs: ["p_key_ids"],
    },
    "public.money_due_work(integer)": {
      touches:
        "Reads deferred public.stripe_connect_events, due and parked public.donation_saga_outbox operations (with private.posted_refund_reservations), unpaid line-based public.donations, auto-post work via public.auto_post_due_work, and active or disconnected public.payment_provider_accounts and public.payment_account_bindings (with private.ended_payment_cursors) across organizations; only create_payment operations and auto_post_due_work filter to active organizations",
      whyCallerCannotChoose:
        "Takes only p_limit (integer); has no organization or row argument",
    },
    "public.open_media_purge_run(integer)": {
      touches:
        "Updates and inserts only untenanted public.media_purge_runs; touches no organization rows",
      whyCallerCannotChoose:
        "Takes only p_ttl_seconds (integer) and operates solely on global public.media_purge_runs",
    },
    "public.posted_gifts_contract_due(integer)": {
      touches:
        "Reads public.legal_entities, public.tenants, and private.accounting_source_readiness_changes across all active organizations",
      whyCallerCannotChoose:
        "Takes only p_limit (integer); has no organization or row argument",
    },
    "public.purge_intake_attempts()": {
      touches:
        "Deletes expired rows from private.intake_rate_attempts and public.signed_in_repeat_checks across all organizations",
      whyCallerCannotChoose: "Takes no arguments",
    },
    "public.read_eve_governance_for_worker()": {
      touches:
        "Reads the single global public.eve_governance_state row (id = 'global'); touches no organization rows",
      whyCallerCannotChoose: "Takes no arguments",
    },
    "public.recurring_due_work(integer)": {
      touches:
        "Reads due public.recurring_provider_ops and public.stripe_connect_events across all organizations",
      whyCallerCannotChoose:
        "Takes only p_limit (integer); has no organization or row argument",
    },
    "public.report_import_purge()": {
      touches:
        "Reads tenant_guard.import_purge_mode and up to 100 rows from tenant_guard.import_purge_due across all organizations",
      whyCallerCannotChoose: "Takes no arguments",
    },
    "public.request_import_sweeps(integer)": {
      touches:
        "Reads public.tenants and inserts periodic workflows/chunk.requested rows into public.workflow_dispatch_requests across all organizations",
      whyCallerCannotChoose:
        "Takes only p_limit (integer); orders due organizations globally by (tenant_id, subject_id) with no organization or row argument",
    },
    "public.settlement_due_work(integer)": {
      touches:
        "Reads public.payment_provider_accounts, public.tenants, public.payment_account_bindings, public.stripe_connect_events, and private.settlement_accounts across all active organizations",
      whyCallerCannotChoose:
        "Takes only p_limit (integer); has no organization or row argument",
    },
    "public.trim_agent_credentials(integer)": {
      touches:
        "Deletes expired authz.agent_authorization_requests and authz.agent_tokens across all organizations",
      whyCallerCannotChoose:
        "Takes only p_limit (integer); deletes oldest expired credentials globally with no organization or row argument",
    },
    "public.trim_sign_in_windows()": {
      touches:
        "Deletes expired rows from untenanted private.sign_in_windows; touches no organization rows",
      whyCallerCannotChoose: "Takes no arguments",
    },
    "public.website_recheck_page(bigint)": {
      touches:
        "Reads verified public.site_domains, public.tenants, and public.site_domain_verification_attempts across all active organizations",
      whyCallerCannotChoose:
        "Takes only p_after (bigint generation cursor); paginates globally by generation with no organization or row argument",
    },
    "public.clear_sign_in_account(text)": {
      touches:
        "Updates only untenanted private.sign_in_windows keyed by sha256(p_account); touches no organization rows",
      whyCallerCannotChoose:
        "Operates solely on global pre-organization sign-in rate-limit windows",
    },
    "public.extend_link_issuance_lease(text, uuid, integer)": {
      touches:
        "Updates only untenanted private.link_issuance_leases keyed by (sha256(normalize_email(p_account)), p_token); touches no organization rows",
      whyCallerCannotChoose:
        "Operates solely on global pre-organization link-issuance leases requiring both email digest and matching lease token",
      allowedUuidOrTenantArgs: ["p_token"],
    },
    "public.login_ids_at_address(text)": {
      touches:
        "Reads auth.users (id) matching normalize_email(p_email); touches no organization table",
      whyCallerCannotChoose:
        "Pre-organization lookup on global auth.users keyed only by normalized email address",
    },
    "public.release_link_issuance_lease(text, uuid)": {
      touches:
        "Deletes only from untenanted private.link_issuance_leases matching (sha256(normalize_email(p_account)), p_token); touches no organization rows",
      whyCallerCannotChoose:
        "Operates solely on global pre-organization link-issuance leases requiring both email digest and matching lease token",
      allowedUuidOrTenantArgs: ["p_token"],
    },
    "public.release_sign_in_attempt(text, text, timestamp with time zone, boolean)":
      {
        touches:
          "Updates only untenanted private.sign_in_windows; touches no organization rows",
        whyCallerCannotChoose:
          "Operates solely on global pre-organization sign-in rate-limit windows",
      },
    "public.reserve_sign_in_attempt(text, text)": {
      touches:
        "Inserts/updates only untenanted private.sign_in_windows via private.sign_in_reserve; touches no organization rows",
      whyCallerCannotChoose:
        "Operates solely on global pre-organization sign-in rate-limit windows",
    },
    "public.settle_sign_in_attempt(text, text, timestamp with time zone, text)":
      {
        touches:
          "Updates only untenanted private.sign_in_windows; touches no organization rows",
        whyCallerCannotChoose:
          "Operates solely on global pre-organization sign-in rate-limit windows",
      },
    "public.donor_account_addresses(text)": {
      touches:
        "Reads auth.users, authz.memberships, public.tenants, private.core_surface_hosts, and private.donor_account_names across active and suspended organizations for one email address when a donor-account zone is configured",
      whyCallerCannotChoose:
        "Takes only p_email (text), excludes platform operators, and returns only the email owner's live donor memberships and hosts with no organization or row argument; called only via readDonorAccountAddresses in packages/api/src/auth/account-address-request.ts to mail each organization's address after answering",
    },
    "public.sole_recovery_membership(text)": {
      touches:
        "Reads auth.users, authz.memberships, and public.tenants across all active organizations for one email address before sign-in",
      whyCallerCannotChoose:
        "Takes only p_email (text) and enforces HAVING count(DISTINCT tenant_id) = 1 excluding platform operators; returns empty if zero or multiple organizations match, with no organization argument",
    },
    "public.take_link_issuance(text, text)": {
      touches:
        "Deletes expired rows and upserts counters in untenanted private.link_issuance_windows; touches no organization rows",
      whyCallerCannotChoose:
        "Operates solely on global pre-organization link-issuance rate-limit windows",
    },
    "public.take_link_issuance_lease(text)": {
      touches:
        "Deletes expired rows and upserts a lease in untenanted private.link_issuance_leases; touches no organization rows",
      whyCallerCannotChoose:
        "Operates solely on global pre-organization link-issuance leases keyed by sha256(normalize_email(p_account))",
    },
    "public.take_sign_in_mail(text, text)": {
      touches:
        "Counts requests in private.link_issuance_windows via private.count_link_issuance. It reads and writes no organization rows",
      whyCallerCannotChoose:
        "Takes only p_account and p_address for global mail limits before sign-in. Neither argument selects an organization",
    },
    "public.take_sign_in_attempt(text, text)": {
      touches:
        "Inserts/updates only untenanted private.sign_in_windows via private.sign_in_reserve; touches no organization rows",
      whyCallerCannotChoose:
        "Operates solely on global pre-organization sign-in rate-limit windows",
    },
    "public.apply_crm_view_settings_patch(jsonb, jsonb)": {
      touches: "Touches no database tables (IMMUTABLE JSON merge helper)",
      whyCallerCannotChoose:
        "Pure IMMUTABLE transform over its two JSONB inputs with no database access",
    },
    "public.import_sweep_cadences()": {
      touches: "Touches no database tables (IMMUTABLE constant VALUES row)",
      whyCallerCannotChoose: "Takes no arguments and returns a fixed constant",
    },
    "public.issue_domain_check_start()": {
      touches:
        "Touches no database tables; returns pg_catalog.clock_timestamp()",
      whyCallerCannotChoose: "Takes no arguments",
    },
    "public.mail_receipt_clock()": {
      touches:
        "Touches no database tables; returns formatted UTC pg_catalog.clock_timestamp()",
      whyCallerCannotChoose: "Takes no arguments",
    },
    "public.mail_suppression_key(text)": {
      touches:
        "Touches no database tables (IMMUTABLE email normalization helper)",
      whyCallerCannotChoose:
        "Pure IMMUTABLE string normalization with no database access",
    },
    "public.normalize_currency_code(text)": {
      touches:
        "Touches no database tables (IMMUTABLE currency code normalizer)",
      whyCallerCannotChoose:
        "Pure IMMUTABLE string normalization with no database access",
    },
    "public.normalize_email(text)": {
      touches: "Touches no database tables (IMMUTABLE NFKC email normalizer)",
      whyCallerCannotChoose:
        "Pure IMMUTABLE string normalization with no database access",
    },
    "public.recurring_event_types()": {
      touches:
        "Touches no database tables (IMMUTABLE constant Stripe event-type array)",
      whyCallerCannotChoose: "Takes no arguments and returns a fixed constant",
    },
  }),
);

export const DOCUMENTED_PRE_ANCHOR_WORKERS = new Map<string, string>(
  Object.entries({
    "public.acquire_workflow_work_claim(uuid, text, text, text, integer)":
      "Frozen P1 pre-anchor workflow claim entry in WORKER_WRAPPER_TENANT_ARG_EXCEPTIONS; creates a new claim row for the caller-supplied organization",
    "tenant_guard.acquire_workflow_work_claim(uuid, text, text, text, integer)":
      "Guarded body of the frozen P1 pre-anchor workflow claim entry in WORKER_WRAPPER_TENANT_ARG_EXCEPTIONS",
  }),
);

export const WORKER_WRITES_BY_DESIGN = new Map<string, WorkerDesignedWrite>(
  Object.entries({
    "public.set_eve_release_safety_control": {
      tables: ["public.eve_launch_manifests", "public.eve_launch_records"],
      reason:
        "Platform emergency stop invoked by a verified operator in their own organization; ends every active Eve launch on the platform",
    },
  }),
);

type WorkerUntenantedWrite = {
  tables: string[];
  phases: readonly ("cross" | "body" | "missing_anchor")[];
  reason: string;
};

export const WORKER_UNTENANTED_WRITES_BY_DESIGN = new Map<
  string,
  WorkerUntenantedWrite
>(
  Object.entries({
    ...RECEIVING_UNTENANTED_WRITES,
    "public.advance_login_link_epoch": {
      tables: ["private.login_link_epochs"],
      phases: ["cross"],
      reason:
        "Takes only p_user_id (no foreign argument in the cross call) and bumps that own user's per-user sign-in epoch; writes nothing for unknown or NULL user IDs",
    },
    "public.mail_delivery_apply_event": {
      tables: ["private.mail_event_holds"],
      phases: ["missing_anchor"],
      reason:
        "Parks unmatched or message-less Resend delivery webhooks in the untenanted hold staging table without touching any organization's rows",
    },
    "public.mail_inbound_store": {
      tables: ["private.mail_event_holds"],
      phases: ["cross", "missing_anchor"],
      reason:
        "Parks unmatched or tenant-conflicting Resend inbound webhooks in the untenanted hold staging table without touching any organization's rows",
    },
    "public.reserve_login_finish": {
      tables: ["private.link_issuance_leases"],
      phases: ["cross", "missing_anchor"],
      reason:
        "Takes only p_user_id (no foreign argument in the cross call) and acquires a 30-second pre-organization lease in untenanted private.link_issuance_leases before checking auth.users; touches no organization rows",
    },
    "public.reset_unconfirmed_login": {
      tables: ["auth.users"],
      phases: ["cross"],
      reason:
        "Takes only p_user_id (no foreign argument in the cross call) and clears unconfirmed password and metadata on that own user's global auth.users row; writes nothing for confirmed, unknown, or NULL user IDs",
    },
    "public.set_eve_release_safety_control": {
      tables: ["public.eve_governance_state"],
      phases: ["body"],
      reason:
        "Global platform governance state row updated by verified own-organization Eve release safety control calls",
    },
  }),
);

const WORKER_UNREACHED_BY_REASON: [string, string[]][] = [
  [
    "Until the one-time start is installed no Field Account scope can have an integrity anchor, even in the disposable database",
    [
      "public.check_field_account_integrity(uuid, text)",
      "public.repair_due_field_account_integrity_case(uuid, text, uuid)",
    ],
  ],
  [
    "Retired legacy invoker writers whose direct table DML privileges were revoked from service_role (or whose two-argument overload is ambiguous under named parameters)",
    [
      "public.atomic_create_post_with_audit(uuid, uuid, text, jsonb, uuid, text, text, text, text, text, text)",
      "public.atomic_delete_comment_thread(uuid, uuid)",
      "public.atomic_delete_comment_thread(uuid, uuid, uuid, text, text)",
      "public.atomic_delete_post_with_audit(uuid, uuid, uuid, text, jsonb, text, text)",
      "public.atomic_fire_post(uuid, uuid, uuid)",
      "public.atomic_like_post(uuid, uuid, uuid)",
      "public.atomic_pray_for_post(uuid, uuid, uuid)",
      "public.atomic_unfire_post(uuid, uuid, uuid)",
      "public.atomic_unlike_post(uuid, uuid, uuid)",
      "public.atomic_unpray_for_post(uuid, uuid, uuid)",
      "public.atomic_update_missionary_with_audit(uuid, uuid, uuid, jsonb, text, text)",
      "public.atomic_update_post_with_audit(uuid, uuid, uuid, jsonb, text, text, text)",
      "public.atomic_update_profile_with_audit(uuid, uuid, uuid, jsonb, text, text)",
      "public.missionary_activity_create(uuid, uuid, uuid, uuid, text, text, text, timestamp with time zone)",
      "public.missionary_follower_request_write(uuid, uuid, uuid, text, uuid, text, text)",
      "public.missionary_own_record_write(uuid, uuid, uuid, jsonb)",
      "public.missionary_task_write(uuid, uuid, uuid, text, uuid, jsonb)",
      "public.missionary_workspace_activity_create(uuid, uuid, uuid, text, text, text, timestamp with time zone)",
      "public.missionary_workspace_donor_write(uuid, uuid, uuid, jsonb)",
      "public.missionary_workspace_follower_request_write(uuid, uuid, text, uuid, text, text)",
      "public.missionary_workspace_post_delete(uuid, uuid, uuid, text, text)",
      "public.missionary_workspace_record_write(uuid, uuid, jsonb)",
      "public.missionary_workspace_task_write(uuid, uuid, text, uuid, jsonb)",
    ],
  ],
  [
    "Retired legacy invoker writer whose own call stops at P0002 'Parent comment not found' because the seeded parent comment belongs to a different post before reaching its revoked table INSERT",
    ["public.atomic_add_post_comment(uuid, uuid, uuid, text, uuid)"],
  ],
  [
    "Read-only predicates and projections (16 postgres SECURITY DEFINER functions) that answer the default false, true, status, or empty result on the shared seeded row",
    [
      "authz.receipt_target_log_current(uuid, uuid)",
      "authz.receipt_target_withhold(uuid, uuid)",
      "authz.receipt_version_obsolete(uuid, uuid, text)",
      "authz.reconciled_receipt_parent_accepted(uuid, uuid)",
      "authz.reissued_receipt_owed(uuid, uuid)",
      "authz.reissued_receipt_still_due(uuid, uuid)",
      "public.actor_gifts_without_donor(uuid, uuid)",
      "public.link_names_giving_history(text)",
      "public.login_recovery_unused(uuid, timestamp with time zone)",
      "public.mail_link_source_id(text, text)",
      "public.posted_gift_effective_lines_for_tenant(uuid, uuid, uuid, uuid, date, date)",
      "public.protected_link_origin(text)",
      "public.receipt_donor_has_accepted(uuid, uuid, uuid)",
      "public.receipt_file_frozen_projection(gift_receipt_files)",
      "public.receipt_file_reissue_pending(gift_receipt_files)",
      "public.receipt_resend_authorized(uuid, uuid, uuid)",
    ],
  ],
  [
    "Protected-link, landing, account-claim, and address-change commands under tenant_guard row security that require a live Core surface host mapping, unspent digest, or open claim state",
    [
      "public.admit_invitation_link_recipient(text, text, text)",
      "public.admit_membership_link_recipient(uuid, text, text, text)",
      "public.admit_site_link_recipient(uuid, text, text, text)",
      "public.confirm_protected_landing(text, text, bytea, bigint, text, uuid)",
      "public.consume_protected_landing(text, text, bytea, bigint, text, uuid)",
      "public.finish_address_change(text, text, bytea, bigint, text, uuid, uuid, boolean)",
      "public.issue_address_change(uuid, text, uuid, text, text, text, bytea, bytea, text, bytea, bytea, integer, boolean, bigint)",
      "public.issue_invitation_link(text, uuid, text, text, text, bytea, bytea, integer)",
      "public.issue_membership_protected_link(uuid, text, text, uuid, text, text, bytea, bytea, integer)",
      "public.issue_site_protected_link(uuid, text, text, uuid, text, text, bytea, bytea, integer)",
      "public.open_protected_landing(text, text, bytea, bigint, text)",
      "public.press_protected_link(text, text, bytea, bigint, bytea, bytea, bytea)",
      "public.read_protected_landing(text, text, bytea, bigint)",
      "public.record_address_change(text, text, bytea, bigint, text, uuid)",
      "public.redeem_protected_link(text, text, bytea, bigint, bytea, bytea)",
      "public.seal_protected_landing(text, text, bytea, bigint, bytea)",
      "public.stash_protected_landing_session(text, text, bytea, bigint, text, uuid, bytea)",
      "tenant_guard.admit_link_recipient(uuid, bigint, text, text, text)",
      "tenant_guard.admit_recovery_recipient(uuid, bigint, text)",
      "tenant_guard.confirm_protected_landing(uuid, text, text, bytea, bigint, text, uuid)",
      "tenant_guard.consume_protected_landing(uuid, text, text, bytea, bigint, text, uuid)",
      "tenant_guard.finish_address_change(uuid, text, text, bytea, bigint, text, uuid, uuid, boolean)",
      "tenant_guard.home_name_generation(uuid, text)",
      "tenant_guard.issue_account_claim_link(uuid, uuid, text, bytea, bytea, bytea)",
      "tenant_guard.issue_account_claim_token(uuid, uuid, bytea)",
      "tenant_guard.issue_address_change(uuid, bigint, text, uuid, text, text, text, bytea, bytea, text, bytea, bytea, integer, boolean, bigint)",
      "tenant_guard.issue_invitation_link(uuid, bigint, text, uuid, text, text, text, bytea, bytea, integer)",
      "tenant_guard.issue_protected_link(uuid, bigint, text, text, uuid, text, text, bytea, bytea, integer)",
      "tenant_guard.issue_registration_link(uuid, bigint, uuid, text, text, bytea, bytea, integer)",
      "tenant_guard.issue_recurring_proof_link(uuid, uuid, uuid, text, bytea, bytea, bytea)",
      "tenant_guard.open_protected_landing(uuid, text, text, bytea, bigint, text)",
      "tenant_guard.press_protected_link(uuid, text, text, bytea, bigint, bytea, bytea, bytea)",
      "tenant_guard.read_protected_landing(uuid, text, text, bytea, bigint)",
      "tenant_guard.record_address_change(uuid, text, text, bytea, bigint, text, uuid)",
      "tenant_guard.redeem_protected_link(uuid, text, text, bytea, bigint, bytea, bytea)",
      "tenant_guard.seal_protected_landing(uuid, text, text, bytea, bigint, bytea)",
      "tenant_guard.stash_protected_landing_session(uuid, text, text, bytea, bigint, text, uuid, bytea)",
    ],
  ],
  [
    "Import chunk, storage-hold and purge commands under tenant_guard row security that require an active phase lease, purge-execute mode, or hold work item",
    [
      "public.apply_import_chunk(uuid, bigint)",
      "public.plan_import_storage_holds(uuid, bigint, integer, integer)",
      "public.purge_import_chunk(uuid, bigint, text)",
      "public.record_import_storage_hold(uuid, bigint, uuid, text)",
      "public.stage_import_chunk(uuid, bigint, bigint, bigint, jsonb, boolean)",
      "public.write_imported_person(uuid, bigint, uuid, integer, integer, uuid, jsonb, uuid[])",
      "tenant_guard.apply_import_chunk(uuid, uuid, bigint)",
      "tenant_guard.claim_import_chunk(uuid, text, uuid)",
      "tenant_guard.claim_import_purge(uuid, uuid)",
      "tenant_guard.plan_import_storage_holds(uuid, uuid, bigint, integer, integer)",
      "tenant_guard.purge_import_chunk(uuid, uuid, bigint, text)",
      "tenant_guard.record_import_storage_hold(uuid, uuid, bigint, uuid, text)",
      "tenant_guard.stage_import_chunk(uuid, uuid, bigint, bigint, bigint, jsonb, boolean)",
      "tenant_guard.write_imported_person(uuid, uuid, bigint, uuid, integer, integer, uuid, jsonb, uuid[])",
    ],
  ],
  [
    "Giving intake, provider-operation, payment-event, and reconciliation commands under tenant_guard row security that require an admitted host, claimed event/operation lease, or provider comparison page",
    [
      "public.begin_line_gift(text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid)",
      "public.begin_recurring_gift(text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text)",
      "public.claim_provider_operation(uuid, integer)",
      "public.compare_provider_payments(uuid, jsonb)",
      "public.compare_provider_reversals(uuid, jsonb)",
      "public.defer_payment_event(uuid, integer)",
      "public.ended_payment_comparison(uuid, jsonb)",
      "public.reconcile_payment_account(uuid, jsonb)",
      "public.record_provider_event_failure(uuid, integer, text, text, boolean, integer)",
      "public.record_provider_operation_result(uuid, integer, jsonb)",
      "public.reduce_deferred_refund(uuid, integer)",
      "public.signed_in_gift_for_fund(uuid, text, jsonb)",
      "public.signed_in_gift_for_worker(uuid, text, jsonb)",
      "public.signed_in_recurring_gift_for_fund(uuid, jsonb)",
      "public.signed_in_recurring_gift_for_worker(uuid, jsonb)",
      "tenant_guard.begin_checked_line_gift(uuid, text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text)",
      "tenant_guard.begin_line_gift(uuid, text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid)",
      "tenant_guard.begin_recurring_gift(uuid, text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text)",
      "tenant_guard.check_signed_in_repeat_gift(uuid, text, text, jsonb, bigint, uuid, jsonb)",
      "tenant_guard.claim_provider_operation(uuid, uuid, integer)",
      "tenant_guard.compare_provider_payments(uuid, uuid, jsonb)",
      "tenant_guard.compare_provider_reversals(uuid, uuid, jsonb)",
      "tenant_guard.defer_payment_event(uuid, uuid, integer)",
      "tenant_guard.ended_payment_comparison(uuid, uuid, jsonb)",
      "tenant_guard.reconcile_payment_account(uuid, uuid, jsonb)",
      "tenant_guard.record_provider_event_failure(uuid, uuid, integer, text, text, boolean, integer)",
      "tenant_guard.record_provider_operation_result(uuid, uuid, integer, jsonb)",
      "tenant_guard.reduce_deferred_refund(uuid, uuid, integer)",
      "tenant_guard.signed_in_gift(uuid, jsonb, text, jsonb)",
      "tenant_guard.signed_in_recurring_gift(uuid, jsonb, jsonb)",
    ],
  ],
  [
    "Mail delivery, frozen-mail, suppression, and inbound-email commands under tenant_guard row security that require a frozen, suppressed, unproven, or matching dispatch-request state",
    [
      "public.mail_frozen_claim(uuid, uuid, text, text[], text)",
      "public.mail_frozen_settle(uuid, uuid, integer, text, text, text, text)",
      "public.mail_prepare_test_request(uuid, uuid, uuid, uuid)",
      "public.mark_tenant_email_settings_inbound_proven(uuid, timestamp with time zone, text)",
      "tenant_guard.mail_delivery_receipt_request_anchored(uuid, uuid, uuid, text)",
      "tenant_guard.mail_frozen_claim(uuid, uuid, text, text[], text)",
      "tenant_guard.mail_frozen_settle(uuid, uuid, integer, text, text, text, text)",
      "tenant_guard.mail_prepare_test_request(uuid, uuid, uuid, uuid)",
      "tenant_guard.mark_tenant_email_settings_inbound_proven(uuid, uuid, timestamp with time zone, text)",
    ],
  ],
  [
    "Domain claim, site publish, export audit, file cleanup, workflow dispatch, Eve monitor claim, and invitation commands under tenant_guard row security that require a specific live capability, attempt, or unleased state",
    [
      "public.claim_eve_engineering_monitor_for_worker(uuid, text, timestamp with time zone, integer)",
      "public.claim_file_removal(uuid)",
      "public.claim_verified_domain(uuid, timestamp with time zone, jsonb)",
      "public.complete_workflow_dispatch_request(uuid, integer, text[])",
      "public.discard_file(uuid, text)",
      "public.finish_file_removal(uuid, integer, text)",
      "public.fulfil_site_publish(uuid, uuid, uuid, text, jsonb, uuid[], uuid[], uuid[], uuid, timestamp with time zone, jsonb, text, uuid[], uuid[], text[], text[], timestamp with time zone)",
      "public.mint_member_invitation(uuid, integer)",
      "public.read_member_invitation_dispatch(uuid, uuid, uuid)",
      "public.record_checked_file(uuid, text, bigint, text, text)",
      "public.record_workflow_dispatch_failure(uuid, integer, text, text, boolean, integer)",
      "tenant_guard.claim_eve_engineering_monitor_for_worker(uuid, text, timestamp with time zone, integer)",
      "tenant_guard.claim_file_removal(uuid, uuid)",
      "tenant_guard.claim_verified_domain(uuid, uuid, timestamp with time zone, jsonb)",
      "tenant_guard.complete_workflow_dispatch_request(uuid, uuid, integer, text[])",
      "tenant_guard.discard_file(uuid, uuid, text)",
      "tenant_guard.finish_file_removal(uuid, uuid, integer, text)",
      "tenant_guard.fulfil_site_publish(uuid, uuid, uuid, uuid, text, jsonb, uuid[], uuid[], uuid[], uuid, timestamp with time zone, jsonb, text, uuid[], uuid[], text[], text[], timestamp with time zone)",
      "tenant_guard.mint_member_invitation(uuid, uuid, integer)",
      "tenant_guard.read_member_invitation_dispatch(uuid, uuid, uuid)",
      "tenant_guard.record_checked_file(uuid, uuid, text, bigint, text, text)",
      "tenant_guard.record_workflow_dispatch_failure(uuid, uuid, integer, text, text, boolean, integer)",
    ],
  ],
];

export const WORKER_UNREACHED_OWN_CALLS = new Map<string, string>(
  WORKER_UNREACHED_BY_REASON.flatMap(([reason, signatures]) =>
    signatures.map((signature): [string, string] => [signature, reason]),
  ),
);

const WORKER_NAMED_ROW = new Map<string, string | null>(
  Object.entries({
    ...REVERSAL_NAMED_ROWS,
    ...RECEIVING_NAMED_ROWS,
    "repair_due_field_account_integrity_case.case_id":
      "private.field_account_integrity_cases",
    access_digest: "authz.agent_tokens:access_digest",
    account_id: "public.payment_provider_accounts",
    acting_profile_id: "operator profile",
    actor_id: "public.eve_session_ownership:owner_actor_id",
    actor_profile_id: "operator profile",
    actor_user_id: "staff membership:user_id",
    adjustment_id: "public.contribution_adjustments",
    after_membership_id: "authz.memberships",
    assignment_id: "missionary membership",
    binding_id: "public.payment_account_bindings",
    candidate: "public.email_send_logs",
    candidate_inbox_id: "public.support_inboxes",
    child: "receipt resend",
    claim_token: "public.gift_receipt_files:claim_token",
    client_id: "authz.agent_authorization_requests:client_id",
    code_digest: "authz.agent_authorization_requests:code_digest",
    correction_id: "public.contribution_corrections",
    correction_request_id: "public.contribution_correction_requests",
    current: "receipt delivery",
    decider_profile_id: "operator profile",
    dispatch_id: "public.workflow_dispatch_requests",
    dispatch_request_id: "public.workflow_dispatch_requests",
    duplicate_id: "public.donor_merge_candidates",
    email_send_log_id: "public.email_send_logs",
    event_id: "public.stripe_connect_events",
    existing_landing_digest: "public.protected_action_links:landing_digest",
    facts_id: "public.gift_receipt_facts",
    fencing_token: "public.workflow_chunk_leases:fencing_token",
    file_id: "private.stored_files",
    finding_id: "public.eve_engineering_findings",
    generation: "public.site_domains:generation",
    initiator_id: null,
    intent_id: "public.publish_intents",
    invitation_selector: "public.membership_invitations:selector",
    key_id: null,
    landing_digest: "public.protected_action_links:landing_digest",
    lease_token: "public.eve_notification_records:lease_token",
    log: "receipt delivery",
    login_id: "public.account_links:user_id",
    message_id: null,
    monitor_id: "public.eve_engineering_monitor_configs",
    name_generation: "public.site_domains:generation",
    object_id: null,
    observed_assignment_id: "staff membership",
    observed_by: "operator profile:user_id",
    op: "public.recurring_provider_ops",
    operation_id: "public.donation_saga_outbox",
    operator_id: "operator profile:user_id",
    page_media_asset_id: "public.media_assets",
    page_referenced_fund_id: "public.funds",
    page_referenced_worker_id: "public.missionaries",
    parent_id: "public.post_comments",
    provider_message_id: null,
    provider_reference_id: null,
    recipient_profile_id: "operator profile",
    recipient_user_id: "public.profiles:user_id",
    record_id: "receipt delivery",
    refresh_digest: "authz.agent_tokens:refresh_digest",
    request_id: "public.workflow_dispatch_requests",
    scan_id: "private.crm_duplicate_scans",
    selector: "public.protected_action_links:selector",
    separate_from: "public.parties",
    settings_id: "public.tenant_email_settings",
    snapshot_id: "public.contribution_receipt_snapshots",
    source_id: "posted staged gift",
    staged: "public.staged_gifts",
    storage_hold_id: "public.imports_migration_storage_holds",
    stripe_event_id: null,
    support_message_id: "public.support_messages",
    ticket: null,
    "record_settlement_failure.ticket": "settlement read",
    verifier_digest: "public.protected_action_links:verifier_digest",
    viewer_profile_id: "operator profile",
    "advance_contribution_refund_attempt.attempt_id":
      "public.contribution_refund_attempts",
    "advance_contribution_refund_attempt.expected_updated_at":
      "public.contribution_refund_attempts:updated_at",
    "advance_login_link_epoch.user_id": "public.profiles:user_id",
    "apply_contribution_adjustment_locked.correction_request_id":
      "pending adjustment request",
    "apply_contribution_adjustment_locked.donation_id": "legacy donation",
    "attach_backfilled_donor_avatar.asset_id": "donor backfill asset",
    "attach_backfilled_donor_avatar.user_id": "public.account_links:user_id",
    "atomic_create_post_with_audit.missionary_id":
      "public.missionaries:profile_id",
    "bind_sign_in.user_id": "public.profiles:user_id",
    "bring_in_held_import_row.membership_id": "staff membership",
    "bring_in_held_import_row.operation_id": null,
    "check_cms_media_source.actor_id": "staff membership:user_id",
    "check_cms_media_source.asset_id": "website upload",
    "check_cms_media_source.assignment_id": "staff membership",
    "checkout_payment_state.intake_id": "public.donations",
    "checkout_payment_state.missionary_id": null,
    "close_account.user_id": "staff membership:user_id",
    "close_account.session_id": "staff session:id",
    "issue_closure_code.code_digest": null,
    "prove_closure_code.code_digest": null,
    "issue_closure_code.user_id": "staff membership:user_id",
    "issue_closure_code.session_id": "staff session:id",
    "prove_closure_code.user_id": "staff membership:user_id",
    "prove_closure_code.session_id": "staff session:id",
    "finish_identity_obligation.id": "private.identity_obligations",
    "finish_identity_obligation.lease": "private.identity_obligations:lease",
    "identity_image_keys.id": "private.identity_obligations",
    "identity_image_keys.lease": "private.identity_obligations:lease",
    "checkout_payment_state.user_id": "public.account_links:user_id",
    "claim_contribution_refund_attempt_locked.correction_request_id":
      "pending refund request",
    "claim_contribution_refund_attempt_locked.donation_id": "legacy donation",
    "claim_workflow_chunk.dispatch_request_id": "import chunk dispatch",
    "cms_media_preparation.actor_id": "staff membership:user_id",
    "cms_media_preparation.asset_id": "website upload",
    "cms_media_preparation.assignment_id": "staff membership",
    "complete_media_purge_claim.claim_id": "public.media_purge_claims",
    "complete_media_purge_claim.fencing_token": "media purge run:fencing_token",
    "complete_workflow_chunk.dispatch_request_id": "import chunk dispatch",
    "confirm_cms_media_registration.actor_id": "staff membership:user_id",
    "confirm_cms_media_registration.asset_id": "website upload",
    "confirm_cms_media_registration.assignment_id": "staff membership",
    "confirm_payment_account_onboarding.intent_id":
      "public.payment_onboarding_intents",
    "contribution_refund_replay_current.attempt_id":
      "public.contribution_refund_attempts",
    "contribution_refund_replay_current.expected_updated_at":
      "public.contribution_refund_attempts:updated_at",
    "converge_contribution_refund_attempt_locked.attempt_id":
      "public.contribution_refund_attempts",
    "decide_eve_policy_approval.initiator_id": "operator profile:user_id",
    "decide_import_address_holder.membership_id": "staff membership",
    "decide_import_address_holder.operation_id": null,
    "decide_import_review_rows.membership_id": "staff membership",
    "edit_import_problem_rows.membership_id": "staff membership",
    "decide_import_review_rows.operation_id": null,
    "discard_backfilled_donor_avatar.asset_id": "donor backfill asset",
    "discard_backfilled_donor_avatar.user_id": "public.account_links:user_id",
    "end_agent_connection_by_token.digest": "authz.agent_tokens:access_digest",
    "expire_held_import_rows.dispatch_request_id": "import chunk dispatch",
    "finalize_contribution_refund_attempt_locked.expected_updated_at":
      "public.contribution_refund_attempts:updated_at",
    "finalize_contribution_refund_attempt_locked.idempotency_key":
      "public.contribution_refund_attempts:idempotency_key",
    "finish_address_change.request_id": null,
    "finish_eve_engineering_monitor_run_for_worker.run_id":
      "public.eve_engineering_monitor_runs",
    "finish_import_file_read.dispatch_request_id": "import file dispatch",
    "gift_receipt_file_fail.file_id": "public.gift_receipt_files",
    "gift_receipt_file_finish.file_id": "public.gift_receipt_files",
    "give_up_held_review.dispatch_request_id": "held review dispatch",
    "give_up_import.dispatch_request_id": "import chunk dispatch",
    "halt_imports_kind.monitor_id": null,
    "issue_account_claim_token.claim_id": "public.account_claim_requests",
    "issue_recurring_proof_link.group_id": "public.recurring_groups",
    "issue_registration_link.recipient_email": "recipient auth email:email",
    "issue_registration_link.selector": null,
    "issue_sign_in.selector": null,
    "issue_sign_in.sender_id": "public.tenant_email_settings",
    "leave_out_held_import_row.membership_id": "staff membership",
    "leave_out_held_import_row.operation_id": null,
    "leave_out_held_import_row.record_id": "public.donors:party_id",
    "login_address_at.mailbox": "private.donor_logins:mailbox",
    "login_link_epoch.user_id": "public.profiles:user_id",
    "login_recovery_unused.user_id": "public.profiles:user_id",
    "mail_delivery_claim.id": "receipt delivery",
    "mail_delivery_claim_anchored.id": "receipt delivery",
    "mail_delivery_repair_anchored.gift_id": "posted staged gift",
    "mail_delivery_settle.id": "receipt delivery",
    "mail_delivery_settle_anchored.id": "receipt delivery",
    "mail_frozen_claim.id": "receipt delivery",
    "mail_frozen_settle.id": "receipt delivery",
    "mail_frozen_settle_after.id": "receipt delivery",
    "mail_prepare_test_request.request_id": null,
    "mail_read_test_sender.membership_id": "staff membership",
    "mark_tenant_email_settings_inbound_proven.connection_verified_at":
      "public.tenant_email_settings:connection_verified_at",
    "missionary_activities.profile_id": "missionary profile",
    "missionary_activity_create.profile_id": "missionary profile",
    "missionary_directory.profile_id": "missionary profile",
    "missionary_follower_request_write.id": "public.follower_requests",
    "missionary_follower_request_write.profile_id": "missionary profile",
    "missionary_follower_requests.profile_id": "missionary profile",
    "missionary_own_record.profile_id": "missionary profile",
    "missionary_own_record_write.profile_id": "missionary profile",
    "missionary_owned_tasks.profile_id": "missionary profile",
    "missionary_task_write.id": "public.missionary_tasks",
    "missionary_task_write.profile_id": "missionary profile",
    "missionary_workspace_follower_request_write.id":
      "public.follower_requests",
    "missionary_workspace_task_write.id": "public.missionary_tasks",
    "note_contribution_refund_recovery.attempt_id":
      "public.contribution_refund_attempts",
    "note_contribution_refund_recovery.expected_updated_at":
      "public.contribution_refund_attempts:updated_at",
    "organization_account_membership.email": "donor auth email:email",
    "pause_workflow_chunk.dispatch_request_id": "import chunk dispatch",
    "read_crm_person_revisions.record_ids": "public.donors:party_id",
    "read_held_import_rows.membership_id": "staff membership",
    "read_held_review.dispatch_request_id": "held review dispatch",
    "read_held_review_status.membership_id": "staff membership",
    "read_import_cell_edits.dispatch_request_id": "import chunk dispatch",
    "read_import_duplicates.membership_id": "staff membership",
    "read_import_file_job.dispatch_request_id": "import file dispatch",
    "read_import_file_values.membership_id": "staff membership",
    "read_import_job.dispatch_request_id": "import chunk dispatch",
    "read_import_option_values.membership_id": "staff membership",
    "read_import_people.after": null,
    "read_import_people.membership_id": "staff membership",
    "read_import_people_restrictions.membership_id": "staff membership",
    "read_import_people_restrictions.people": "public.donors:party_id",
    "read_import_review_records.membership_id": "staff membership",
    "read_import_review_rows.membership_id": "staff membership",
    "read_waiting_import.dispatch_request_id": "import waiting dispatch",
    "record_export_audit.membership_id": "staff membership",
    "record_import_duplicates.dispatch_request_id": "import chunk dispatch",
    "record_import_file_verdict.dispatch_request_id": "import file dispatch",
    "record_import_lost_fields.dispatch_request_id": "import chunk dispatch",
    "record_import_outcomes.dispatch_request_id": "import chunk dispatch",
    "record_staff_proof.session_id": "staff session:id",
    "record_tenant_email_provider_facts.connection_verified_at":
      "public.tenant_email_settings:connection_verified_at",
    "record_tenant_email_provider_facts.membership_id": "staff membership",
    "record_workflow_dispatch_outcome.event_ids": null,
    "reissued_receipt_still_due.id": "receipt delivery",
    "release_contribution_refund_claim_locked.expected_updated_at":
      "public.contribution_refund_attempts:updated_at",
    "reserve_donor_login.mailbox": "private.donor_logins:mailbox",
    "release_contribution_refund_claim_locked.idempotency_key":
      "public.contribution_refund_attempts:idempotency_key",
    "release_eve_engineering_monitor_lease.lease_token":
      "public.eve_engineering_monitor_configs:lease_token",
    "release_eve_engineering_monitor_lease_for_worker.lease_token":
      "public.eve_engineering_monitor_configs:lease_token",
    "renew_workflow_chunk.dispatch_request_id": "import chunk dispatch",
    "replace_staged_gift_allocations.expected_status":
      "public.staged_gifts:status",
    "request_waiting_import.dispatch_request_id": "import waiting dispatch",
    "selected_missionary.profile_id": "missionary profile",
    "settle_held_review.dispatch_request_id": "held review dispatch",
    "settle_import_stop.dispatch_request_id": "import chunk dispatch",
    "signed_in_giver_starts_unnamed.missionary_id": null,
    "signed_in_giver_starts_unnamed.user_id": "public.account_links:user_id",
    "start_backfill_donor_avatar.user_id": "public.account_links:user_id",
    "start_waiting_import.dispatch_request_id": "import waiting dispatch",
    "stop_claimed_import.dispatch_request_id": "import chunk dispatch",
    "stop_held_review.membership_id": "staff membership",
    "stop_held_review.request_id": "held review request",
    "stop_import_file_read.dispatch_request_id": "import file dispatch",
    "stop_import_job.dispatch_request_id": "import waiting dispatch",
    "tenant_login_emails.user_ids": "public.account_links:user_id",
    "tenant_member_profiles.after_membership_id": null,
    "tenant_member_profiles.profile_ids": "missionary profile",
    "tenant_member_profiles.user_ids": "missionary profile:user_id",
    "upsert_eve_engineering_finding.id": null,
    "upsert_eve_engineering_finding.run_id":
      "public.eve_engineering_monitor_runs",
    "user_membership_tenants.user_id": "public.profiles:user_id",
  }),
);

const COMPOSITE_TYPES = new Map<string, string>([
  ["donors", "public.donors"],
  ["funds", "public.funds"],
  ["gift_receipt_files", "public.gift_receipt_files"],
  ["missionaries", "public.missionaries"],
  ["posts", "public.posts"],
]);

export const TENANT_ANCHORED_WORKERS = new Map<
  string,
  { anchor: string; liveCallerTenantSource: string }
>(
  Object.entries({
    ...RECEIVING_TENANT_ANCHORED,
    "public.admin_contributions_summary": {
      anchor: "p_tenant_id",
      liveCallerTenantSource:
        "No live application caller; expand-only compatibility reader retained for rolling deploys after staff reads moved onto caller-session commands",
    },
    "public.claim_due_eve_engineering_monitors": {
      anchor: "p_tenant_id",
      liveCallerTenantSource:
        "Wrapped only by claimDueEveEngineeringMonitors in packages/api/src/eve/engineering-monitors/store.ts with zero live workflow callers (packages/eve-runtime/src/monitors/sweep.ts uses list_due_eve_engineering_monitors and claim_eve_engineering_monitor_for_worker)",
    },
    "public.donor_account_label": {
      anchor: "p_tenant_id",
      liveCallerTenantSource:
        "Called only via readDonorAccountLabel in packages/api/src/identity/protected-links.ts from packages/api/src/auth/website-hand-off.ts using the server-resolved organization tenantId from the verified website hand-off",
    },
    "public.login_address_at": {
      anchor: "p_tenant_id",
      liveCallerTenantSource:
        "loginAddressAt in packages/api/src/auth/sign-in.ts uses the resolved donor account host after checking membership. Recovery in auth/link-request.ts uses the resolved account, site or sole membership",
    },
    "public.mail_read_tenant_sender": {
      anchor: "p_tenant_id",
      liveCallerTenantSource:
        "Called only via readSystemTenantSender in packages/api/src/email/sender-secrets.ts from inbound-email-processing.ts (stored email_inbound_messages.tenant_id), email/gateway.ts (swept email_send_logs or workflow_dispatch_requests tenant_id), and auth/auth-mail.ts (server-resolved verified host, invitation, membership, or claim tenant_id)",
    },
    "public.organization_account_membership": {
      anchor: "p_tenant_id",
      liveCallerTenantSource:
        "Called only via readOrganizationAccount in packages/api/src/identity/protected-links.ts from packages/api/src/auth/link-request.ts using the server-resolved tenantId from the request's verified donor-account host",
    },
    "public.organization_account_site": {
      anchor: "p_tenant_id",
      liveCallerTenantSource:
        "Called only via readOrganizationAccountSite in packages/api/src/identity/protected-links.ts from packages/api/src/auth/website-hand-off.ts using the server-resolved tenantId from the verified donor-account host",
    },
    "public.tenant_member_profiles": {
      anchor: "p_tenant_id",
      liveCallerTenantSource:
        "Called only via listTenantMembers in packages/api/src/shared/tenant-members.ts from email/test-send-mail.ts (authenticated withOperation/deliverAuthorizedTestSend tenant after mail_read_test_sender membership check) and eve/notifications/store.ts (verified admin session tenant or worker notification record tenant)",
    },
    "tenant_guard.issue_sign_in": {
      anchor: "p_tenant_id",
      liveCallerTenantSource:
        "public.issue_sign_in takes the tenant from the public.tenant_email_settings row matching both p_sender_id and p_expected_tenant_id. The selector and digests describe a new link",
    },
    "tenant_guard.home_name_generation": {
      anchor: "p_tenant_id",
      liveCallerTenantSource:
        "No live TypeScript or SQL caller; expand-only compatibility body retained after N5 part 2 PR 1 replaced generation-anchored link wrappers",
    },
  }),
);

const WORKER_ANCHOR_OVERRIDES = new Map<string, string>([
  ...[...TENANT_ANCHORED_WORKERS].map(
    ([qualified, { anchor }]): [string, string] => [qualified, anchor],
  ),
  ...Object.entries({
    "authz.selected_missionary": "p_assignment_id",
    "public.append_eve_shared_context_claim": "p_claim",
    "public.atomic_create_post_with_audit": "p_missionary_id",
    "public.checkout_payment_state": "p_fund_id",
    "public.confirm_payment_account_onboarding": "p_snapshot",
    "public.consult_eve_approval_budget_policy": "p_actor_profile_id",
    "public.consult_eve_runtime_budget_policy": "p_session_id",
    "public.create_eve_admin_memory": "p_actor_profile_id",
    "public.finalize_contribution_refund_attempt_locked": "p_idempotency_key",
    "public.issue_invitation_link": "p_invitation_selector",
    "public.mail_delivery_apply_event": "p_event",
    "public.mail_delivery_open": "p_request",
    "public.mail_inbound_store": "p_message",
    "public.missionary_activities": "p_assignment_id",
    "public.missionary_activity_create": "p_assignment_id",
    "public.missionary_directory": "p_assignment_id",
    "public.missionary_follower_request_write": "p_assignment_id",
    "public.missionary_follower_requests": "p_assignment_id",
    "public.missionary_own_record": "p_assignment_id",
    "public.missionary_own_record_write": "p_assignment_id",
    "public.missionary_owned_tasks": "p_assignment_id",
    "public.missionary_task_write": "p_assignment_id",
    "public.record_eve_governance_decision_for_worker": "p_record",
    "public.record_staff_proof": "p_session_id",
    "public.release_contribution_refund_claim_locked": "p_idempotency_key",
    "public.request_eve_policy_approval": "p_actor_profile_id",
    "public.reserve_donor_login": "p_site_id",
    "public.resolve_eve_shared_context_conflict": "p_resolution",
    "public.set_eve_admin_memory_auto_save": "p_actor_profile_id",
    "public.set_eve_release_safety_control": "p_actor_profile_id",
    "public.upsert_eve_engineering_finding": "p_run_id",
    "tenant_guard.confirm_payment_account_onboarding": "p_intent_id",
    "tenant_guard.issue_invitation_link": "p_invitation_selector",
    "tenant_guard.reserve_donor_login": "p_site_id",
    "tenant_guard.signed_in_gift": "p_anchor",
    "tenant_guard.signed_in_recurring_gift": "p_anchor",
  }),
]);

const idOf = (organization: Organization, name: string, column = "id") =>
  String(seededRow(organization, name)[column]);

const VALID_LAUNCH_TARGET: Json = {
  deploymentId: "dpl_sweep",
  environment: "production",
  evalConfigRevision: "a".repeat(64),
  governanceStateVersion: 1,
  migrationVersion: "20270101000000_sweep",
  modelPolicyRevision: "b".repeat(64),
  policyVersion: 1,
  revision: "c".repeat(40),
};

const WORKER_JSON_TENANT_ANCHORS = new Set([
  "append_eve_shared_context_claim.claim",
  "mail_inbound_store.message",
  "resolve_eve_shared_context_conflict.resolution",
]);

const WORKER_JSON_ANCHOR = new Map<
  string,
  (
    anchor: Organization | null,
    other: Organization,
    tenantOrg: Organization,
  ) => Json | null
>(
  Object.entries({
    "append_eve_shared_context_claim.claim": (anchor, other, tenantOrg) => ({
      ...seededRow(other, "public.eve_shared_context_claims"),
      id: idOf(other, "next shared context claim"),
      tenant_id: tenantOrg.side.tenant,
      root_session_id: anchor
        ? idOf(anchor, "public.eve_session_ownership", "session_id")
        : null,
      related_claim_ids:
        anchor === other
          ? []
          : [idOf(other, "public.eve_shared_context_claims")],
      relationship: anchor === other ? "independent" : "supports",
      created_at: new Date().toISOString(),
    }),
    "confirm_payment_account_onboarding.snapshot": (anchor, other) => ({
      id: other.side.account,
      provider_account_id: other.side.account,
      livemode: true,
      card_payments_status: "active",
      metadata: {
        asym_onboarding_intent: anchor
          ? idOf(anchor, "public.payment_onboarding_intents")
          : null,
      },
      tenant_id: other.side.tenant,
    }),
    "mail_delivery_apply_event.event": (anchor, other) => ({
      event_id: `evt_sweep_${randomUUID()}`,
      type: "email.delivered",
      message_id: anchor
        ? idOf(anchor, "receipt delivery", "resend_message_id")
        : null,
      tenant_id: other.side.tenant,
      recipients: [`${other.marker.toLowerCase()}@example.test`],
    }),
    "mail_delivery_open.request": (anchor) => ({
      purpose: "receipt",
      submission_key: `sweep-${randomUUID()}`,
      source_kind: "staged_gift",
      source_id: anchor ? idOf(anchor, "posted staged gift") : null,
      staged_gift_id: anchor ? idOf(anchor, "posted staged gift") : null,
      recipient_kind: "donor",
      recipient_id: anchor ? idOf(anchor, "public.donors") : null,
      consent: { allowed: true },
      sender_ready: true,
      request_digest: "a".repeat(64),
    }),
    "mail_inbound_store.message": (anchor, _other, tenantOrg) => ({
      event_id: `evt_in_${randomUUID()}`,
      resend_email_id: anchor
        ? idOf(anchor, "public.email_inbound_messages", "resend_email_id")
        : null,
      tenant_id: tenantOrg.side.tenant,
      from_email: "sender@example.test",
      subject: "Sweep",
      to_recipients: anchor
        ? [`inbox@${anchor.marker.toLowerCase()}.example.test`]
        : [],
      cc_recipients: [],
      bcc_recipients: [],
    }),
    "record_eve_governance_decision_for_worker.record": (anchor, other) => ({
      id: idOf(other, "public.eve_run_summaries"),
      action: "sweep.worker.check",
      target: "sweep",
      decision: "allowed",
      reason: "Sweep worker check",
      status: "completed",
      stateVersion: 1,
      initiatedByProfileId: anchor ? idOf(anchor, "operator profile") : null,
      accountableTrigger: "worker",
      summary: { note: "sweep" },
    }),
    "resolve_eve_shared_context_conflict.resolution": (
      anchor,
      other,
      tenantOrg,
    ) => ({
      id: randomUUID(),
      tenant_id: tenantOrg.side.tenant,
      conflict_id: anchor
        ? idOf(anchor, "public.eve_shared_context_conflicts")
        : null,
      resolver_actor_id: other.operator.user,
      policy_id: "sweep-policy",
      selected_claim_ids: [idOf(other, "public.eve_shared_context_claims")],
      evidence: [{ note: "sweep" }],
      outcome: "resolved",
      created_at: new Date().toISOString(),
    }),
    "signed_in_gift.anchor": (anchor) =>
      anchor ? { kind: "fund", id: idOf(anchor, "public.funds") } : null,
    "signed_in_recurring_gift.anchor": (anchor) =>
      anchor ? { kind: "fund", id: idOf(anchor, "public.funds") } : null,
  }),
);

const giftLines = (organization: Organization): Json => [
  { fund_id: idOf(organization, "public.funds"), amount: 1000 },
];

const signedInGiftRequest = (organization: Organization): Json => ({
  user_id: organization.donor.user,
  lines: giftLines(organization),
});

const giftActor = (organization: Organization): Json => ({
  user_id: organization.donor.user,
  donor_id: idOf(organization, "public.donors"),
});

const workerMedia = (organization: Organization): Json => [
  {
    type: "image",
    url: `/api/media/${idOf(organization, "missionary photo")}`,
  },
];

const siteBody = (organization: Organization): Json => ({
  href: `/workers/${idOf(organization, "public.missionaries")}`,
});

const taskPatch = (organization: Organization): Json => ({
  title: "Sweep task",
  donor_id: idOf(organization, "public.donors"),
});

const WORKER_JSON_ARGUMENTS = new Map<string, WorkerJsonArgument>(
  Object.entries({
    ...REVERSAL_JSON_ARGUMENTS,
    ...RECEIVING_JSON_ARGUMENTS,
    "advance_contribution_refund_attempt.charge_snapshot": {
      namesNoRow: "Stripe charge snapshot stored on the refund attempt",
      value: { id: "ch_sweep", amount: 1000 },
    },
    "advance_contribution_refund_attempt.parameters": {
      namesNoRow: "Provider refund request parameters stored on the attempt",
      value: { amount: 1000 },
    },
    "append_eve_shared_context_claim.conflict": {
      names: (organization) => {
        const claim = seededRow(
          organization,
          "public.eve_shared_context_claims",
        );

        return {
          id: randomUUID(),
          tenant_id: organization.side.tenant,
          root_session_id: idOf(
            organization,
            "public.eve_session_ownership",
            "session_id",
          ),
          field_path: String(claim.field_path),
          claim_ids: [
            idOf(organization, "next shared context claim"),
            idOf(organization, "public.eve_shared_context_claims"),
          ],
          risk: String(claim.risk),
          created_at: new Date().toISOString(),
        };
      },
    },
    "apply_account_event.snapshot": {
      names: (organization) => ({
        id: organization.side.account,
        charges_enabled: true,
        payouts_enabled: true,
      }),
    },
    "apply_contribution_adjustment_locked.confirmed_receipt_delivery": {
      names: (organization) => ({
        deliveryId: idOf(organization, "receipt delivery"),
      }),
    },
    "apply_contribution_adjustment_locked.effective_values": {
      names: (organization) => ({
        fundId: idOf(organization, "public.funds"),
        missionaryId: idOf(organization, "public.missionaries"),
      }),
    },
    "apply_invoice.payments": {
      namesNoRow: "Stripe invoice payment rows from webhook payload",
      value: [],
    },
    "atomic_create_post_with_audit.media": { names: workerMedia },
    "atomic_delete_post_with_audit.details": {
      namesNoRow: "Audit log metadata stored verbatim",
      value: {},
    },
    "atomic_update_missionary_with_audit.updates": {
      namesNoRow: "Missionary profile text fields updated on the named row",
      value: { bio: "Sweep" },
    },
    "atomic_update_post_with_audit.updates": {
      namesNoRow: "Post text fields updated on the named row",
      value: { content: "Sweep" },
    },
    "atomic_update_profile_with_audit.updates": {
      namesNoRow: "Profile text fields updated on the named row",
      value: { first_name: "Sweep" },
    },
    "attest_eve_launch_runtime.target": {
      namesNoRow: "Runtime release revisions attested for a launch manifest",
      value: VALID_LAUNCH_TARGET,
    },
    "begin_checked_line_gift.actor": { names: giftActor },
    "begin_checked_line_gift.contact": {
      namesNoRow: "Donor contact text for checkout",
      value: { email: "sweep@example.test", name: "Sweep" },
    },
    "begin_checked_line_gift.lines": { names: giftLines },
    "begin_line_gift.actor": { names: giftActor },
    "begin_line_gift.contact": {
      namesNoRow: "Donor contact text for checkout",
      value: { email: "sweep@example.test", name: "Sweep" },
    },
    "begin_line_gift.lines": { names: giftLines },
    "begin_recurring_gift.actor": { names: giftActor },
    "begin_recurring_gift.contact": {
      namesNoRow: "Donor contact text for recurring checkout",
      value: { email: "sweep@example.test", name: "Sweep" },
    },
    "begin_recurring_gift.lines": { names: giftLines },
    "check_crm_people.rows": {
      names: (organization) => [
        {
          row_number: 1,
          record_id: idOf(organization, "public.donors", "party_id"),
          given: [{ field: "first_name", value: "Sweep" }],
        },
      ],
    },
    "check_signed_in_repeat_gift.lines": { names: giftLines },
    "check_signed_in_repeat_gift.provider": {
      namesNoRow: "Stripe customer and payment method references",
      value: {},
    },
    "checkout_shown_terms.targets": {
      names: (organization) => [
        { fund_id: idOf(organization, "public.funds") },
      ],
    },
    "claim_correction_receipt_snapshot.content": {
      namesNoRow: "Rendered receipt snapshot payload stored verbatim",
      value: {},
    },
    "claim_verified_domain.evidence": {
      namesNoRow: "DNS verification observation payload stored verbatim",
      value: {},
    },
    "compare_provider_payments.page": {
      namesNoRow: "Stripe payment list page compared against the anchored run",
      value: [],
    },
    "compare_provider_reversals.page": {
      namesNoRow: "Stripe refund list page compared against the anchored run",
      value: [],
    },
    "complete_workflow_chunk.result": {
      namesNoRow: "Chunk completion summary stored on the workflow chunk",
      value: {},
    },
    "confirm_payment_account_onboarding.snapshot": {
      names: (organization) => ({
        id: organization.side.account,
        livemode: true,
        metadata: {
          asym_onboarding_intent: idOf(
            organization,
            "public.payment_onboarding_intents",
          ),
        },
      }),
    },
    "converge_contribution_refund_attempt_locked.provider_outcome": {
      namesNoRow: "Stripe refund status payload",
      value: { status: "succeeded" },
    },
    "bring_in_held_import_row.items": {
      names: (organization) => [
        {
          row_number: 2,
          record_id: idOf(organization, "public.donors", "party_id"),
          prior_request_id: null,
          changes: [{ field: "first_name", kept: false, result: "Sweep" }],
          email_match: null,
          household_rows: 0,
          may_replace: false,
        },
      ],
    },
    "decide_import_review_rows.rows": {
      namesNoRow: "Row review choices for the anchored import",
      value: [],
    },
    "declare_media_finalize.variants": {
      namesNoRow: "Generated image variant dimensions and keys",
      value: {},
    },
    "edit_import_problem_rows.changes": {
      namesNoRow: "Staged row number to exclude during plan review",
      value: { row: 2 },
    },
    "ended_payment_comparison.reply": {
      namesNoRow: "Reconciliation completion payload",
      value: {},
    },
    "enqueue_eve_notification_record.envelope": {
      namesNoRow: "Notification subject and body payload",
      value: { subject: "Sweep" },
    },
    "ensure_contribution_approval_sla_notifications.notifications": {
      names: (organization) => [
        {
          recipient_profile_id: idOf(organization, "operator profile"),
          channel: "email",
          kind: "reminder",
          dedupe_key: `sweep_${randomUUID()}`,
        },
      ],
    },
    "ensure_contribution_approval_sla_notifications.payload": {
      namesNoRow: "Notification metadata stored on SLA alerts",
      value: {},
    },
    "file_crm_duplicates.rows": {
      names: (organization) => [
        {
          row_number: 1,
          identity: `import/${idOf(organization, "public.imports_migration_imports")}/1`,
          added_id: idOf(organization, "public.donors", "party_id"),
          matched_id: idOf(organization, "public.parties"),
          reason: "same_email",
        },
      ],
    },
    "finalize_contribution_refund_attempt_locked.holder_context": {
      names: (organization) => ({
        actorProfileId: idOf(organization, "operator profile"),
        stagedGiftId: idOf(organization, "public.staged_gifts"),
        reason: "Sweep",
      }),
    },
    "finalize_contribution_refund_attempt_locked.provider_outcome": {
      namesNoRow: "Stripe refund status payload",
      value: { status: "succeeded" },
    },
    "cms_media_preparation.payload": {
      namesNoRow:
        "Picture preparation metadata, source attributes, or failure reason; names no organization row IDs",
      value: {},
    },
    "find_crm_people.rows": {
      names: (organization) => [
        {
          row_number: 1,
          email: idOf(organization, "public.donors", "email"),
          first_name: organization.marker,
          last_name: "donor",
        },
      ],
    },
    "finish_import_file_read.column_ends": {
      namesNoRow: "Parsed CSV column-end offsets stored on the upload",
      value: [1],
    },
    "finish_import_file_read.header_reads": {
      namesNoRow: "Candidate header rows and counts stored on the upload",
      value: [{ row: 1, rowCount: 1, columns: [] }],
    },
    "finish_import_file_read.samples": {
      namesNoRow:
        "Non-ASCII byte samples stored on the upload for encoding confirmation",
      value: [],
    },
    "finish_import_file_read.sheets": {
      namesNoRow:
        "Worksheet names and row counts parsed from an Excel import file; null for CSV uploads",
      value: null,
    },
    "fulfil_site_publish.navigation_body": { names: siteBody },
    "fulfil_site_publish.page_body": { names: siteBody },
    "mail_delivery_claim.consent": {
      namesNoRow: "Boolean mail consent result checked during delivery claim",
      value: { allowed: true },
    },
    "mail_delivery_claim_anchored.consent": {
      namesNoRow: "Boolean mail consent result checked during delivery claim",
      value: { allowed: true },
    },
    "mail_delivery_open_anchored.request": {
      names: (organization) => ({
        purpose: "receipt",
        submission_key: `sweep-${randomUUID()}`,
        source_kind: "staged_gift",
        source_id: idOf(organization, "posted staged gift"),
        staged_gift_id: idOf(organization, "posted staged gift"),
        recipient_kind: "donor",
        recipient_id: idOf(organization, "public.donors"),
        consent: { allowed: true },
        sender_ready: true,
        request_digest: "a".repeat(64),
      }),
    },
    "missionary_own_record_write.patch": {
      namesNoRow: "Missionary own profile text fields",
      value: { bio: "Sweep" },
    },
    "missionary_task_write.patch": { names: taskPatch },
    "missionary_workspace_donor_write.patch": {
      namesNoRow: "Supporter note fields on the named donor row",
      value: { phone: "555-0100" },
    },
    "missionary_workspace_record_write.patch": {
      namesNoRow: "Missionary own profile text fields",
      value: { bio: "Sweep" },
    },
    "missionary_workspace_task_write.patch": { names: taskPatch },
    "read_import_duplicates.rows": {
      namesNoRow: "Whole row numbers read from the anchored import",
      value: [1],
    },
    "reconcile_payment_account.snapshot": {
      names: (organization) => ({
        id: organization.side.account,
        charges_enabled: true,
        payouts_enabled: true,
      }),
    },
    "record_domain_check.observations": {
      namesNoRow:
        "DNS and TLS probe results for the anchored domain generation",
      value: [{ proof_step: "control", passed: false, evidence: {} }],
    },
    "record_eve_engineering_finding_outcome_for_worker.outcome": {
      namesNoRow: "Monitor finding outcome metadata stored on the finding row",
      value: { status: "checked" },
    },
    "record_export_audit.details": {
      namesNoRow: "Export audit metadata stored verbatim",
      value: {},
    },
    "record_import_duplicates.duplicates": {
      names: (organization) => [
        {
          row_number: 1,
          duplicate_id: idOf(organization, "public.donor_merge_candidates"),
          duplicate_kind: "possible_duplicate",
          other_record_id: idOf(organization, "public.donors", "party_id"),
        },
      ],
    },
    "record_import_lost_fields.fields": {
      namesNoRow: "Field keys whose rights ended during import",
      value: [],
    },
    "record_import_lost_fields.outcomes": {
      names: (organization) => [
        {
          row_number: 2,
          outcome: "added",
          reason_code: null,
          added_record_id: idOf(organization, "public.donors", "party_id"),
        },
      ],
    },
    "record_import_outcomes.outcomes": {
      names: (organization) => [
        {
          row_number: 2,
          outcome: "added",
          reason_code: null,
          added_record_id: idOf(organization, "public.donors", "party_id"),
        },
      ],
    },
    "stop_import_file_read.sheets": {
      namesNoRow:
        "Worksheet names and row counts parsed before stopping an Excel file read; null for CSV uploads",
      value: null,
    },
    "record_import_plan_rows.rows": {
      namesNoRow: "Planned import rows stored under the anchored import",
      value: [],
    },
    "record_mail_suppression_audit.details": {
      namesNoRow: "Suppression audit metadata stored verbatim",
      value: {},
    },
    "record_provider_operation_result.result": {
      namesNoRow: "Provider operation result stored on the anchored operation",
      value: {},
    },
    "record_recurring_op_result.res": {
      namesNoRow:
        "Recurring provider operation result stored on the anchored op",
      value: {},
    },
    "record_settlement_page.page": {
      namesNoRow: "Stripe settlement page stored on the anchored sync run",
      value: [],
    },
    "record_tenant_email_provider_facts.facts": {
      namesNoRow: "Verified Resend domain and DKIM facts stored on settings",
      value: {
        domain_authenticated: true,
        dkim_verified: true,
        spf_verified: true,
        deliverability_score: 95,
        validation_snapshot: {},
        inbound_domain_proven: null,
      },
    },
    "recurring_restart_terms.actor": { names: giftActor },
    "replace_staged_gift_allocations.allocations": {
      names: (organization) => [
        {
          fund_id: idOf(organization, "public.funds"),
          amount: organization.cents,
        },
      ],
    },
    "settle_held_review.result": {
      namesNoRow: "What happened to the row of the anchored review",
      value: {
        row_number: 2,
        outcome: "filled_in",
        reason_code: null,
        added_record_id: null,
        changed: true,
      },
    },
    "signed_in_gift.request": { names: signedInGiftRequest },
    "signed_in_gift_for_fund.request": { names: signedInGiftRequest },
    "signed_in_gift_for_worker.request": { names: signedInGiftRequest },
    "signed_in_recurring_gift.req": { names: signedInGiftRequest },
    "signed_in_recurring_gift_for_fund.req": { names: signedInGiftRequest },
    "signed_in_recurring_gift_for_worker.req": { names: signedInGiftRequest },
    "stage_import_chunk.rows": {
      namesNoRow: "Parsed CSV rows staged under the anchored import",
      value: [],
    },
    "stage_import_plan_rows.rows": {
      namesNoRow: "Planned import rows staged under the anchored import",
      value: [],
    },
    "upsert_eve_engineering_finding.safe_evidence": {
      namesNoRow: "Redacted monitor finding evidence stored verbatim",
      value: { repository: "Asymmetric-al/core" },
    },
    "write_imported_person.values": {
      namesNoRow: "Imported contact field values for a new CRM person",
      value: [{ field: "first_name", value: "Sweep" }],
    },
  }),
);

const WORKER_NOT_A_ROW_ID = new Set([
  "action_id",
  "audit_id",
  "decision_id",
  "gate_id",
  "override_id",
  "pinned_action_id",
  "pm_id",
  "scope_id",
  "table_id",
  "tax_id",
]);

const WORKER_CALLER_KEYS = new Set([
  "command",
  "correlation_id",
  "idempotency_key",
  "issuance_key",
  "key",
  "request_id",
]);

const unprefixed = (parameter: Parameter) => parameter.name.replace(/^p_/, "");

const bare = (parameter: Parameter) =>
  unprefixed(parameter).replace(/_ids$/, "_id");

const isTenantParameter = (parameter: Parameter) =>
  [
    "tenant",
    "tenant_id",
    "expected_tenant_id",
    "target_tenant",
    "account_organization",
  ].includes(bare(parameter));

const isGuardParameter = (parameter: Parameter) =>
  isTenantParameter(parameter) ||
  [
    "lease",
    "lease_token",
    "claim_token",
    "fencing_token",
    "expected_updated_at",
    "connection_verified_at",
    "expected_dispatch_id",
    "generation",
    "name_generation",
  ].includes(unprefixed(parameter));

function workerTarget(routine: Routine, parameter: Parameter) {
  const specific = `${routine.name}.${unprefixed(parameter)}`;

  if (WORKER_NAMED_ROW.has(specific)) {
    const entry = WORKER_NAMED_ROW.get(specific);

    if (!entry) {
      return null;
    }

    const [table = "", column = "id"] = entry.split(":");

    return { table, column };
  }

  const normalized = bare(parameter);

  if (WORKER_NAMED_ROW.has(normalized)) {
    const entry = WORKER_NAMED_ROW.get(normalized);

    if (!entry) {
      return null;
    }

    const [table = "", column = "id"] = entry.split(":");

    return { table, column };
  }

  const shared = namedRow(routine, parameter);

  return shared ? { table: shared.table, column: shared.column } : null;
}

export function anchorOf(routine: Routine): Parameter | null {
  const override = WORKER_ANCHOR_OVERRIDES.get(
    `${routine.schema}.${routine.name}`,
  );

  if (override !== undefined) {
    return (
      routine.parameters.find((parameter) => parameter.name === override) ??
      null
    );
  }

  for (const parameter of routine.parameters) {
    if (COMPOSITE_TYPES.has(parameter.type)) {
      return parameter;
    }

    if (
      !isTenantParameter(parameter) &&
      workerTarget(routine, parameter) !== null
    ) {
      return parameter;
    }
  }

  return routine.parameters.find(isTenantParameter) ?? null;
}

export function sweptWorkerRoutines(routines: WorkerRoutine[]) {
  return routines.filter(
    ({ signature }) =>
      !CROSS_ORGANIZATION_BY_DESIGN.has(signature) &&
      !DOCUMENTED_PRE_ANCHOR_WORKERS.has(signature),
  );
}

export function unmappedWorkerParameters(routine: Routine) {
  return routine.parameters.filter((parameter) => {
    if (COMPOSITE_TYPES.has(parameter.type)) {
      return false;
    }

    const name = bare(parameter);

    const identifies =
      parameter.type.startsWith("uuid") ||
      (parameter.type.startsWith("text") && /(^|_)id$/.test(name));

    return (
      identifies &&
      !isTenantParameter(parameter) &&
      !WORKER_CALLER_KEYS.has(name) &&
      !WORKER_NOT_A_ROW_ID.has(name) &&
      !WORKER_NAMED_ROW.has(`${routine.name}.${unprefixed(parameter)}`) &&
      !WORKER_NAMED_ROW.has(name) &&
      workerTarget(routine, parameter) === null
    );
  });
}

export function unknownWorkerJsonParameters(routine: Routine) {
  return routine.parameters.filter((parameter) => {
    if (!parameter.type.startsWith("json")) {
      return false;
    }

    const key = `${routine.name}.${unprefixed(parameter)}`;

    return (
      !WORKER_JSON_ANCHOR.has(key) &&
      !WORKER_JSON_ARGUMENTS.has(key) &&
      !JSON_ARGUMENTS.has(jsonArgumentKey(routine, parameter))
    );
  });
}

export function emptyWorkerRows(routine: Routine, organization: Organization) {
  return routine.parameters.flatMap((parameter) => {
    const target = workerTarget(routine, parameter);

    if (
      target === null ||
      ["p_audit_id", "p_decision_id", "p_override_id"].includes(parameter.name)
    ) {
      return [];
    }

    return (organization.rows.get(target.table)?.[target.column] ?? null) ===
      null
      ? [`${target.table}.${target.column}`]
      : [];
  });
}

export function unexpectedCrossOrganizationArguments(
  routines: WorkerRoutine[],
  allowlist: ReadonlyMap<
    string,
    CrossOrganizationEntry
  > = CROSS_ORGANIZATION_BY_DESIGN,
) {
  const problems: string[] = [];

  for (const routine of routines) {
    const entry = allowlist.get(routine.signature);

    if (!entry) {
      continue;
    }

    if (
      entry.touches.trim() === "" ||
      entry.whyCallerCannotChoose.trim() === ""
    ) {
      problems.push(
        `${routine.signature} is missing a checkable touches or whyCallerCannotChoose reason in CROSS_ORGANIZATION_BY_DESIGN inside tests/unit/acceptance/database-guards/foreign-id-workers.ts.`,
      );
    }

    const allowed = new Set(entry.allowedUuidOrTenantArgs);
    const parameterNames = new Set(routine.parameters.map(({ name }) => name));

    for (const listed of allowed) {
      if (!parameterNames.has(listed)) {
        problems.push(
          `Remove stale allowedUuidOrTenantArgs entry "${listed}" from ${routine.signature} in CROSS_ORGANIZATION_BY_DESIGN inside tests/unit/acceptance/database-guards/foreign-id-workers.ts.`,
        );
      }
    }

    for (const parameter of routine.parameters) {
      const bareName = unprefixed(parameter);

      const looksLikeIdOrTenant =
        parameter.type.includes("uuid") ||
        isTenantParameter(parameter) ||
        /(?:^|_)(?:id|ids|selector|tenant|organization)(?:$|_)/i.test(bareName);

      if (looksLikeIdOrTenant && !allowed.has(parameter.name)) {
        problems.push(
          `Move ${routine.signature} out of CROSS_ORGANIZATION_BY_DESIGN in tests/unit/acceptance/database-guards/foreign-id-workers.ts so the worker sweep tests its anchor, because it accepts ID or organization argument ${parameter.name} (${parameter.type}).`,
        );
      }
    }
  }

  return problems;
}

export function workerSetupGuidance(issues: {
  unmappedIds: string[];
  unknownJson: string[];
  missingAnchors: string[];
  emptyRows: string[];
  crossOrgArgumentViolations: string[];
  staleEntries: string[];
  unexercisedWrites: string[];
}) {
  const lines: string[] = [];

  if (issues.unmappedIds.length > 0) {
    lines.push(
      `Map each new worker ID parameter (${issues.unmappedIds.join(", ")}) to its seeded 'schema.table' (or 'schema.table:column', or null if not a row ID) in WORKER_NAMED_ROW inside tests/unit/acceptance/database-guards/foreign-id-workers.ts.`,
    );
  }

  if (issues.unknownJson.length > 0) {
    lines.push(
      `Add each new worker JSON parameter (${issues.unknownJson.join(", ")}) to WORKER_JSON_ANCHOR (when it carries the anchor row) or WORKER_JSON_ARGUMENTS (with foreign IDs or a namesNoRow reason) in tests/unit/acceptance/database-guards/foreign-id-workers.ts.`,
    );
  }

  if (issues.missingAnchors.length > 0) {
    lines.push(
      `Add each new worker function (${issues.missingAnchors.join(", ")}) to WORKER_ANCHOR_OVERRIDES mapped to its anchor parameter—or, if it intentionally scans across organizations with no ID or organization argument, to CROSS_ORGANIZATION_BY_DESIGN with checkable touches and whyCallerCannotChoose reasons—in tests/unit/acceptance/database-guards/foreign-id-workers.ts.`,
    );
  }

  if (issues.emptyRows.length > 0) {
    lines.push(
      `Seed non-null values for (${issues.emptyRows.join(", ")}) in prepareWorkerRows inside tests/unit/acceptance/database-guards/foreign-id-workers.ts or foreign-id-organizations.ts.`,
    );
  }

  if (issues.crossOrgArgumentViolations.length > 0) {
    lines.push(...issues.crossOrgArgumentViolations);
  }

  if (issues.staleEntries.length > 0) {
    lines.push(
      `Remove or update the stale worker allowlist entries (${issues.staleEntries.join(", ")}) in tests/unit/acceptance/database-guards/foreign-id-workers.ts so they match the current catalog.`,
    );
  }

  if (issues.unexercisedWrites.length > 0) {
    lines.push(
      `Remove unexercised entries (${issues.unexercisedWrites.join(", ")}) from WORKER_WRITES_BY_DESIGN or WORKER_UNTENANTED_WRITES_BY_DESIGN in tests/unit/acceptance/database-guards/foreign-id-workers.ts.`,
    );
  }

  return lines.join("\n");
}

export function staleWorkerEntries(routines: WorkerRoutine[]) {
  const signatures = new Set(routines.map(({ signature }) => signature));
  const swept = sweptWorkerRoutines(routines);

  const sweptQualified = new Set(
    swept.map(({ schema, name }) => `${schema}.${name}`),
  );

  const sweptNames = new Set(
    swept.flatMap((routine) =>
      routine.parameters.flatMap((parameter) => [
        bare(parameter),
        `${routine.name}.${unprefixed(parameter)}`,
      ]),
    ),
  );

  return {
    "CROSS_ORGANIZATION_BY_DESIGN entries no longer present": [
      ...CROSS_ORGANIZATION_BY_DESIGN.keys(),
    ].filter((signature) => !signatures.has(signature)),
    "DOCUMENTED_PRE_ANCHOR_WORKERS entries no longer present": [
      ...DOCUMENTED_PRE_ANCHOR_WORKERS.keys(),
    ].filter((signature) => !signatures.has(signature)),
    "TENANT_ANCHORED_WORKERS entries no longer swept": [
      ...TENANT_ANCHORED_WORKERS.keys(),
    ].filter((qualified) => !sweptQualified.has(qualified)),
    "swept workers anchored on an organization parameter without a TENANT_ANCHORED_WORKERS caller entry":
      swept
        .filter((routine) => {
          const anchor = anchorOf(routine);

          return (
            anchor !== null &&
            isTenantParameter(anchor) &&
            !TENANT_ANCHORED_WORKERS.has(`${routine.schema}.${routine.name}`)
          );
        })
        .map(({ signature }) => signature),
    "WORKER_ANCHOR_OVERRIDES entries no longer swept": [
      ...WORKER_ANCHOR_OVERRIDES.keys(),
    ].filter((qualified) => !sweptQualified.has(qualified)),
    "WORKER_NAMED_ROW entries no longer used": [
      ...WORKER_NAMED_ROW.keys(),
    ].filter((key) => !sweptNames.has(key)),
    "WORKER_JSON_ANCHOR entries no longer used": [
      ...WORKER_JSON_ANCHOR.keys(),
    ].filter((key) => !sweptNames.has(key)),
    "WORKER_JSON_ARGUMENTS entries no longer used": [
      ...WORKER_JSON_ARGUMENTS.keys(),
    ].filter((key) => !sweptNames.has(key)),
    "WORKER_CALL_SETUP entries no longer swept": [
      ...WORKER_CALL_SETUP.keys(),
    ].filter((qualified) => !sweptQualified.has(qualified)),
  };
}

const scalarSchema = z.union([z.string(), z.number(), z.boolean()]);

function scalarText(raw: unknown) {
  const parsed = scalarSchema.safeParse(raw);

  return parsed.success ? String(parsed.data) : "";
}

function byteaValue(raw: unknown): Buffer {
  if (Buffer.isBuffer(raw)) {
    return raw;
  }

  const text = scalarText(raw);

  return text.startsWith("\\x")
    ? Buffer.from(text.slice(2), "hex")
    : Buffer.alloc(32, 2);
}

type WorkerArgument = {
  sqlExpression?: string;
  value: unknown;
  passed: string[];
};

function plainWorkerScalar(routine: Routine, parameter: Parameter) {
  if (
    parameter.name === "p_currency" &&
    (routine.name === "check_field_account_integrity" ||
      routine.name === "repair_due_field_account_integrity_case")
  ) {
    return "usd";
  }

  if (parameter.type === "uuid") {
    if (
      (routine.name === "tenant_member_profiles" &&
        parameter.name === "p_after_membership_id") ||
      (routine.name === "read_import_people" && parameter.name === "p_after") ||
      (routine.name === "read_reversal_items" &&
        parameter.name === "p_after_page_key") ||
      ((routine.name === "checkout_payment_state" ||
        routine.name === "signed_in_giver_starts_unnamed") &&
        parameter.name === "p_missionary_id")
    ) {
      return null;
    }

    return randomUUID();
  }

  if (parameter.type === "bytea") {
    return Buffer.alloc(32, 3);
  }

  if (parameter.type.endsWith("[]")) {
    return "{}";
  }

  if (parameter.type === "boolean") {
    if (
      routine.name === "tenant_member_profiles" &&
      parameter.name === "p_tenant_admin"
    ) {
      return null;
    }

    if (
      routine.name === "checkout_payment_state" &&
      parameter.name === "p_monthly"
    ) {
      return false;
    }

    if (
      routine.name === "settle_import_stop" &&
      parameter.name === "p_is_sure"
    ) {
      return false;
    }

    if (
      routine.name === "bring_in_held_import_row" &&
      parameter.name === "p_probe"
    ) {
      return false;
    }

    if (
      routine.name === "inbound_email_route_dispatch" &&
      parameter.name === "p_check_saved_route"
    ) {
      return false;
    }

    if (
      routine.name === "record_workflow_dispatch_outcome" &&
      (parameter.name === "p_dispatched" ||
        parameter.name === "p_attempt_already_counted")
    ) {
      return false;
    }

    return true;
  }

  if (
    parameter.type === "integer" ||
    parameter.type === "bigint" ||
    parameter.type === "smallint"
  ) {
    if (parameter.name === "p_lifetime_seconds") {
      return 600;
    }

    if (
      parameter.name === "p_lease_seconds" ||
      parameter.name === "p_lease" ||
      parameter.name === "p_retry_backoff_seconds"
    ) {
      return 60;
    }

    if (parameter.name === "p_byte_size") {
      return 1024;
    }

    if (parameter.name === "p_requested_amount") {
      return 100;
    }

    if (
      routine.name === "settle_import_stop" &&
      parameter.name === "p_part_rows"
    ) {
      return 0;
    }

    if (
      routine.name === "finish_import_file_read" &&
      (parameter.name === "p_sheet" || parameter.name === "p_formula_cells")
    ) {
      return null;
    }

    return 1;
  }

  if (parameter.type.startsWith("timestamp") || parameter.type === "date") {
    if (
      routine.name === "record_domain_check" &&
      parameter.name === "p_observed_at"
    ) {
      return null;
    }

    if (parameter.name === "p_observed_at") {
      return new Date(Date.now() - 5000);
    }

    return parameter.name.includes("expires")
      ? new Date(Date.now() + 3_600_000)
      : new Date();
  }

  const bySpecific = new Map<string, string | null>(
    Object.entries({
      ...RECEIVING_SCALARS,
      "apply_contribution_adjustment_locked.adjustment_type": "amount_change",
      "apply_contribution_adjustment_locked.expected_receipt_decision":
        "not_due",
      "apply_contribution_adjustment_locked.source_surface": "contribution_hub",
      "attach_backfilled_donor_avatar.expected_legacy_url":
        "https://legacy.example.test/avatar.png",
      "check_cms_media_source.mime_type": "image/png",
      "checkout_payment_state.key": "11111111-1111-4111-8111-111111111111",
      "checkout_payment_state.payment_intent": null,
      "claim_correction_receipt_snapshot.kind": "email",
      "claim_import_chunk.phase": "validate",
      "cms_media_preparation.action": "begin",
      "complete_eve_notification_attempt.status": "delivered",
      "complete_media_purge_claim.outcome": "failed",
      "decide_eve_policy_approval.initiator_type": "authenticated_admin",
      "donor_portal_gift_page.after": "",
      "edit_import_problem_rows.action": "exclude",
      "finish_eve_engineering_monitor_run_for_worker.status": "succeeded",
      "finish_import_file_read.separator": ",",
      "finish_import_file_read.text_encoding": "utf-8",
      "halt_imports_kind.monitor_id": "M-Q1-1",
      "halt_imports_kind.target": "people_import",
      "inbound_email_ensure_routing_review.reason": "no_route",
      "inbound_email_record_attachments.status": "available",
      "inbound_email_record_body.status": "available",
      "inbound_email_record_dispatch_body.status": "available",
      "inbound_email_record_dispatch_reply_body.status": "available",
      "inbound_email_review_dispatch.reason": "no_route",
      "inbound_email_route_dispatch.from_address": "sweep@example.test",
      "inbound_email_route_to_support_hub.from_address": "sweep@example.test",
      "interrupt_reversal.code": "authority_lost",
      "issue_registration_link.selector": "a".repeat(43),
      "issue_sign_in.selector": "b".repeat(43),
      "reserve_donor_login.link_selector": null,
      "mail_delivery_defer_target_anchored.reason": "recipient_invalid",
      "mail_delivery_receipt_request_anchored.failure_code":
        "recipient_invalid",
      "mail_delivery_repair.purpose": "receipt",
      "mail_delivery_repair.source_kind": "staged_gift",
      "mail_delivery_repair_anchored.purpose": "receipt",
      "mail_frozen_settle.answer": "refused",
      "mail_frozen_settle.message_id": null,
      "mail_frozen_settle_after.answer": "refused",
      "mail_frozen_settle_after.call": "1",
      "mail_frozen_settle_after.code": "provider_refused",
      "mail_frozen_settle_after.message_id": null,
      "mail_frozen_settle_after.retry_after_seconds": "60",
      "mark_tenant_email_settings_inbound_proven.outcome": "recovered",
      "missionary_follower_request_write.operation": "update",
      "missionary_follower_request_write.status": "approved",
      "missionary_workspace_follower_request_write.operation": "update",
      "missionary_workspace_follower_request_write.status": "approved",
      "read_import_file_values.part": "file",
      "read_import_option_values.search": null,
      "read_import_option_values.spelling_after": "0",
      "read_reversal_items.bucket": null,
      "read_reversal_items.family": null,
      "read_reversal_items.reason": null,
      "record_domain_check.observed_by_kind": "operator",
      "record_import_file_verdict.verdict": "clean",
      "record_settlement_failure.class": "read_failed",
      "record_settlement_failure.object_id": "po_sweep1",
      "record_website_recheck.registration": "ok",
      "settle_held_review.code": null,
      "stop_claimed_import.code": "authority_lost",
      "take_intake_attempt.surface": "website",
      "tenant_member_profiles.role": null,
      "upsert_eve_engineering_finding.dedupe_key": "a".repeat(64),
      "upsert_eve_engineering_finding.severity": "low",
      "upsert_eve_engineering_finding.signal_type": "ci_failure",
      "upsert_eve_engineering_finding.status": "open",
    }),
  );

  const specificKey = `${routine.name}.${unprefixed(parameter)}`;

  if (bySpecific.has(specificKey)) {
    return bySpecific.get(specificKey) ?? null;
  }

  if (
    parameter.name === "p_status" &&
    routine.name.includes("workflow_work_claim")
  ) {
    return "released";
  }

  if (
    parameter.name === "p_status" &&
    routine.name.includes("eve_notification")
  ) {
    return "sent";
  }

  const byName = new Map<string, string | null>(
    Object.entries({
      p_action: "crm_export_created",
      p_action_id: "engineering.review_artifact.write",
      p_actor_role: "super_admin",
      p_category: "preference",
      p_channel: "email",
      p_content_digest: "a".repeat(64),
      p_dedupe_key: "a".repeat(64),
      p_email: "sweep@example.test",
      p_eval_status: "passed",
      p_kind: "recovery",
      p_method: "password",
      p_mime_type: "image/png",
      p_mode: "disable",
      p_operation: "update",
      p_outcome: "sent",
      p_policy_hash: "a".repeat(64),
      p_reason: "render_failed",
      p_scope_type: "admin_private",
      p_sha256: "a".repeat(64),
      p_sla_field: "last_reminder_at",
      p_source: "manual",
      p_step: "config",
      p_surface: "donor_account",
      p_switch_key: "github_actions",
      p_target_key: "sweep-target",
      p_withhold: null,
    }),
  );

  if (byName.has(parameter.name)) {
    return byName.get(parameter.name) ?? null;
  }

  return `sweep_${unprefixed(parameter)}`;
}

function argumentFor(
  routine: Routine,
  parameter: Parameter,
  organizationOf: (parameter: Parameter) => Organization | null,
  other: Organization,
  isAnchor: boolean,
  jsonTenantOrg: Organization = other,
): WorkerArgument {
  const organization = organizationOf(parameter);
  const compositeTable = COMPOSITE_TYPES.get(parameter.type);

  if (compositeTable !== undefined) {
    if (organization === null) {
      return {
        sqlExpression: `NULL::${compositeTable}`,
        value: undefined,
        passed: [],
      };
    }

    const id = idOf(organization, compositeTable);

    return {
      sqlExpression: `(SELECT r FROM ${compositeTable} AS r WHERE r.id = $%IDX%::uuid)`,
      value: id,
      passed: [id],
    };
  }

  const key = `${routine.name}.${unprefixed(parameter)}`;

  if (parameter.type.startsWith("json")) {
    const anchorBuilder = isAnchor ? WORKER_JSON_ANCHOR.get(key) : undefined;

    if (anchorBuilder !== undefined) {
      const built = anchorBuilder(organization, other, jsonTenantOrg);
      const serialized = built === null ? null : JSON.stringify(built);

      return {
        value: serialized,
        passed: serialized ? (serialized.match(UNIQUE_VALUES) ?? []) : [],
      };
    }

    if (organization === null) {
      return { value: null, passed: [] };
    }

    const workerJson = WORKER_JSON_ARGUMENTS.get(key);

    if (workerJson !== undefined) {
      const built =
        "names" in workerJson
          ? workerJson.names(organization)
          : workerJson.value;

      const serialized = built === null ? null : JSON.stringify(built);

      return {
        value: serialized,
        passed:
          "names" in workerJson && serialized
            ? (serialized.match(UNIQUE_VALUES) ?? [])
            : [],
      };
    }

    const sharedJson = JSON_ARGUMENTS.get(jsonArgumentKey(routine, parameter));

    if (sharedJson !== undefined) {
      const serialized = JSON.stringify(
        "names" in sharedJson
          ? sharedJson.names(organization)
          : sharedJson.value,
      );

      return {
        value: serialized,
        passed:
          "names" in sharedJson ? (serialized.match(UNIQUE_VALUES) ?? []) : [],
      };
    }

    return { value: "{}", passed: [] };
  }

  if (isTenantParameter(parameter)) {
    if (organization === null) {
      return { value: null, passed: [] };
    }

    return {
      value: organization.side.tenant,
      passed: [organization.side.tenant],
    };
  }

  const target = workerTarget(routine, parameter);

  if (target !== null) {
    if (
      !isAnchor &&
      ["p_audit_id", "p_decision_id", "p_override_id"].includes(parameter.name)
    ) {
      return { value: randomUUID(), passed: [] };
    }

    if (organization === null) {
      return { value: null, passed: [] };
    }

    const raw = seededRow(organization, target.table)[target.column];

    if (
      routine.name === "redeem_sign_in" &&
      parameter.name === "p_code_digest"
    ) {
      return { value: null, passed: [] };
    }

    if (parameter.type === "bytea") {
      return { value: byteaValue(raw), passed: [] };
    }

    if (parameter.type.endsWith("[]")) {
      const text = scalarText(raw);

      return { value: [raw], passed: text === "" ? [] : [text] };
    }

    const text = scalarText(raw);

    return {
      value: raw,
      passed: text === "" ? [] : [text],
    };
  }

  return { value: plainWorkerScalar(routine, parameter), passed: [] };
}

export async function prepareWorkerRows(sweep: Sweep) {
  const { db, organizations } = sweep;

  await db.query("SET LOCAL session_replication_role = replica");

  for (const organization of [organizations.north, organizations.south]) {
    const slug = organization.marker.toLowerCase();
    const messageId = `re_${slug}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;

    await db.query(
      "UPDATE public.email_send_logs SET resend_message_id = $2 WHERE id = $1",
      [idOf(organization, "receipt delivery"), messageId],
    );
    seededRow(organization, "receipt delivery").resend_message_id = messageId;

    const notificationLease = randomUUID();

    await db.query(
      "UPDATE public.eve_notification_records SET lease_token = $2, status = 'sending', attempt_count = 1, lease_expires_at = clock_timestamp() + interval '1 hour' WHERE id = $1",
      [
        idOf(organization, "public.eve_notification_records"),
        notificationLease,
      ],
    );
    seededRow(organization, "public.eve_notification_records").lease_token =
      notificationLease;

    const monitorLease = randomUUID();

    await db.query(
      "UPDATE public.eve_engineering_monitor_configs SET lease_token = $2, lease_expires_at = clock_timestamp() + interval '1 hour' WHERE tenant_id = $1 AND id = $3",
      [
        organization.side.tenant,
        monitorLease,
        idOf(organization, "public.eve_engineering_monitor_configs"),
      ],
    );
    seededRow(
      organization,
      "public.eve_engineering_monitor_configs",
    ).lease_token = monitorLease;

    const claimToken = randomUUID();

    await db.query(
      "UPDATE public.gift_receipt_files SET claim_token = $2, status = 'rendering', pending_reason = NULL, claimed_at = now(), prior_delivery_checked_at = now() WHERE id = $1",
      [idOf(organization, "public.gift_receipt_files"), claimToken],
    );
    seededRow(organization, "public.gift_receipt_files").claim_token =
      claimToken;

    const codeDigest = Buffer.from(
      `${randomUUID()}${randomUUID()}`.replaceAll("-", ""),
      "hex",
    );

    await db.query(
      `UPDATE authz.agent_authorization_requests
            SET client_name = 'Sweep agent', client_read_at = now(),
                decision = 'allowed', decided_at = now(), service_account_id = $3,
                credential_epoch = 1, legal_entity_id = $4, capabilities = ARRAY['accounting.view'],
                code_digest = $2, code_expires_at = clock_timestamp() + interval '1 hour'
          WHERE id = $1`,
      [
        idOf(organization, "authz.agent_authorization_requests"),
        codeDigest,
        idOf(organization, "authz.service_accounts"),
        organization.side.entity,
      ],
    );
    seededRow(organization, "authz.agent_authorization_requests").code_digest =
      `\\x${codeDigest.toString("hex")}`;

    const landingDigest = Buffer.from(
      `${randomUUID()}${randomUUID()}`.replaceAll("-", ""),
      "hex",
    );

    await db.query(
      "UPDATE public.protected_action_links SET landing_digest = $2, landing_expires_at = clock_timestamp() + interval '1 hour', name_generation = $3 WHERE id = $1",
      [
        idOf(organization, "public.protected_action_links"),
        landingDigest,
        seededRow(organization, "public.site_domains").generation,
      ],
    );
    seededRow(organization, "public.protected_action_links").landing_digest =
      `\\x${landingDigest.toString("hex")}`;

    const verifiedAt = new Date().toISOString();

    await db.query(
      "UPDATE public.tenant_email_settings SET is_connected = true, connection_verified_at = $2, default_from_email = $3, inbound_domain_proven = $4 WHERE id = $1",
      [
        idOf(organization, "public.tenant_email_settings"),
        verifiedAt,
        `mail@${slug}.example.test`,
        `${slug}.example.test`,
      ],
    );
    seededRow(
      organization,
      "public.tenant_email_settings",
    ).connection_verified_at = verifiedAt;

    const sessionId = await createProviderSession(
      db,
      organization.staff.user,
      organization.side.tenant,
    );

    organization.rows.set("settlement read", { id: randomUUID() });
    organization.rows.set("staff session", { id: sessionId });
    organization.rows.set("staff membership", {
      id: organization.staff.assignment,
      user_id: organization.staff.user,
    });
    organization.rows.set("missionary membership", {
      id: organization.missionary.assignment,
      user_id: organization.missionary.user,
    });

    const missionaryProfileRows = await db.query(
      "SELECT id FROM public.profiles WHERE user_id = $1 ORDER BY id LIMIT 1",
      [organization.missionary.user],
    );

    const missionaryProfileId = z
      .object({ id: z.string() })
      .parse(missionaryProfileRows.rows[0]).id;

    organization.rows.set("missionary profile", {
      id: missionaryProfileId,
      user_id: organization.missionary.user,
    });

    organization.rows.set("next shared context claim", { id: randomUUID() });

    const legacyDonationId = randomUUID();

    await db.query(
      `INSERT INTO public.donations (id, tenant_id, donor_id, amount, currency, status, intake_format)
         VALUES ($1, $2, $3, 1000, 'USD', 'completed', 'legacy_header')`,
      [
        legacyDonationId,
        organization.side.tenant,
        idOf(organization, "public.donors"),
      ],
    );
    organization.rows.set("legacy donation", { id: legacyDonationId });

    const pendingAdjustmentReqId = randomUUID();

    await db.query(
      `INSERT INTO public.contribution_correction_requests
           (id, tenant_id, donation_id, action_type, reason, source_surface, status)
         VALUES ($1, $2, $3, 'amount_change', 'Sweep adjustment', 'contribution_hub', 'pending')`,
      [pendingAdjustmentReqId, organization.side.tenant, legacyDonationId],
    );
    organization.rows.set("pending adjustment request", {
      id: pendingAdjustmentReqId,
    });

    const pendingRefundReqId = randomUUID();

    await db.query(
      `INSERT INTO public.contribution_correction_requests
           (id, tenant_id, donation_id, action_type, reason, source_surface, status)
         VALUES ($1, $2, $3, 'refund', 'Sweep refund', 'contribution_hub', 'pending')`,
      [pendingRefundReqId, organization.side.tenant, legacyDonationId],
    );
    organization.rows.set("pending refund request", {
      id: pendingRefundReqId,
    });

    const backfillAssetId = idOf(organization, "donor photo");

    await db.query(
      `INSERT INTO public.donor_avatar_uploads
           (tenant_id, asset_id, donor_id, user_id, is_current)
         VALUES ($1, $2, $3, $4, false)
         ON CONFLICT (tenant_id, asset_id)
         DO UPDATE SET donor_id = EXCLUDED.donor_id, user_id = EXCLUDED.user_id, is_current = false, detached_at = NULL`,
      [
        organization.side.tenant,
        backfillAssetId,
        idOf(organization, "public.donors"),
        organization.donor.user,
      ],
    );
    await db.query(
      "UPDATE public.donors SET avatar_url = 'https://legacy.example.test/avatar.png' WHERE id = $1",
      [idOf(organization, "public.donors")],
    );
    organization.rows.set("donor backfill asset", { id: backfillAssetId });

    const purgeRunId = randomUUID();
    const purgeFencingToken = randomUUID();

    await db.query(
      `INSERT INTO public.media_purge_runs (id, fencing_token, expires_at, status)
         VALUES ($1, $2, clock_timestamp() + interval '1 hour', 'running')`,
      [purgeRunId, purgeFencingToken],
    );
    await db.query(
      `UPDATE public.media_purge_claims
            SET run_id = $2, status = 'claimed', completed_at = NULL, failure_code = NULL
          WHERE id = $1`,
      [idOf(organization, "public.media_purge_claims"), purgeRunId],
    );
    organization.rows.set("media purge run", {
      id: purgeRunId,
      fencing_token: purgeFencingToken,
    });

    await db.query(
      `UPDATE public.eve_run_summaries
            SET initiated_by_profile_id = $2
          WHERE id = $1`,
      [
        idOf(organization, "public.eve_run_summaries"),
        idOf(organization, "operator profile"),
      ],
    );

    await db.query(
      `UPDATE public.eve_action_approvals
            SET status = 'pending',
                action_id = 'engineering.review_artifact.write',
                expires_at = clock_timestamp() + interval '1 hour',
                decided_by_profile_id = NULL,
                decision_reason = NULL
          WHERE id = $1`,
      [idOf(organization, "public.eve_action_approvals")],
    );

    await db.query(
      `UPDATE public.eve_engineering_monitor_configs
            SET monitor_type = 'ci_failure'
          WHERE tenant_id = $1 AND id = $2`,
      [
        organization.side.tenant,
        idOf(organization, "public.eve_engineering_monitor_configs"),
      ],
    );
    await db.query(
      `UPDATE public.eve_engineering_monitor_runs
            SET monitor_id = $2
          WHERE id = $1`,
      [
        idOf(organization, "public.eve_engineering_monitor_runs"),
        idOf(organization, "public.eve_engineering_monitor_configs"),
      ],
    );

    await db.query(
      `UPDATE public.eve_notification_records
            SET retention_category = 'notification_record'
          WHERE id = $1`,
      [idOf(organization, "public.eve_notification_records")],
    );
    await db.query(
      `INSERT INTO public.eve_notification_recipient_configs
           (tenant_id, profile_id, enabled, opted_out)
         VALUES ($1, $2, true, false)
         ON CONFLICT (tenant_id, profile_id)
         DO UPDATE SET enabled = true, opted_out = false`,
      [organization.side.tenant, idOf(organization, "operator profile")],
    );

    const importId = randomUUID();
    const operatorProfileId = idOf(organization, "operator profile");
    const planBody = '{"schemaVersion":2,"rowCount":2}';
    const waitingPlanBody = '{"schemaVersion":2,"rowCount":1}';
    const fileSha = "a".repeat(64);

    await db.query(
      `INSERT INTO public.imports_migration_imports
           (tenant_id, environment, id, kind, name, status, revision, created_by, retention_class)
         VALUES ($1, private.imports_environment(), $2, 'people_import', 'Sweep import', 'draft', 1, $3, 'import_draft')`,
      [organization.side.tenant, importId, organization.staff.user],
    );
    await db.query(
      `INSERT INTO public.imports_migration_mapping_versions
           (tenant_id, environment, import_id, version, header_row, separator, columns, confirmed, retention_class)
         VALUES ($1, private.imports_environment(), $2, 1, 1, ',', '[]'::jsonb, true, 'run_staging')`,
      [organization.side.tenant, importId],
    );
    await db.query(
      `INSERT INTO public.imports_migration_plan_revisions
           (tenant_id, environment, import_id, revision, operation_id, mapping_version, schema_version, profile_id, profile_version, row_count, content, content_sha256, retention_class)
         VALUES ($1, private.imports_environment(), $2, 1, $3, 1, 2, 'people', '1', 2, $4, encode(pg_catalog.sha256(pg_catalog.convert_to($4, 'UTF8')), 'hex'), 'run_staging')`,
      [organization.side.tenant, importId, randomUUID(), planBody],
    );
    await db.query(
      `INSERT INTO public.imports_migration_staged_rows
           (tenant_id, environment, import_id, plan_revision, row_number, position, planned, reason_code, decision, fitted_record_ids, content, retention_class)
         VALUES ($1, private.imports_environment(), $2, 1, 1, 1, 'new', 'possible_duplicate', 'add_as_new', ARRAY[$3::uuid], '{"ordinal":1,"disposition":"proposed"}'::jsonb, 'run_staging'),
                ($1, private.imports_environment(), $2, 1, 2, 2, 'new', NULL, NULL, NULL, '{"ordinal":2,"disposition":"proposed"}'::jsonb, 'run_staging')`,
      [
        organization.side.tenant,
        importId,
        idOf(organization, "public.donors", "party_id"),
      ],
    );
    await db.query(
      `UPDATE public.imports_migration_imports
            SET status = 'checking_file',
                revision = 2,
                file_id = $2,
                file_name = 'sweep.csv',
                file_type = 'csv',
                file_bytes = 64,
                mapping_version = 1
          WHERE id = $1`,
      [importId, idOf(organization, "private.stored_files")],
    );
    await db.query(
      `UPDATE public.imports_migration_imports
            SET status = 'ready_to_review',
                revision = 3,
                plan_revision = 1,
                last_plan_revision = 1,
                row_count = 2,
                new_count = 2,
                needs_fixing_count = 0
          WHERE id = $1`,
      [importId],
    );
    await db.query(
      `UPDATE public.imports_migration_imports
            SET status = 'importing',
                revision = 4,
                plan_started_at = now(),
                confirmed_at = now(),
                started_at = now(),
                written_count = 1,
                confirmed_by = $2,
                acting_assignment_id = $3,
                acting_profile_id = $4,
                acting_needs = '["imports.commit"]'::jsonb,
                file_sha256 = $5,
                plan_sha256 = encode(pg_catalog.sha256(pg_catalog.convert_to($6, 'UTF8')), 'hex'),
                schema_version = 2,
                profile_id = 'people',
                profile_version = '1',
                mapped_fields = '["first_name"]'::jsonb,
                retention_class = 'run_evidence',
                finished_at = NULL,
                importing_stopped = NULL
          WHERE id = $1`,
      [
        importId,
        organization.staff.user,
        organization.staff.assignment,
        operatorProfileId,
        fileSha,
        planBody,
      ],
    );
    await db.query(
      `UPDATE public.imports_migration_imports
            SET handed_out_to = 2
          WHERE id = $1`,
      [importId],
    );
    await db.query(
      `INSERT INTO public.imports_migration_row_outcomes
           (tenant_id, environment, import_id, row_number, outcome, added_record_id, retention_class)
         VALUES ($1, private.imports_environment(), $2, 1, 'added', $3, 'run_evidence')`,
      [
        organization.side.tenant,
        importId,
        idOf(organization, "public.donors", "party_id"),
      ],
    );
    organization.rows.set("public.imports_migration_imports", {
      id: importId,
    });

    const importDispatchId = randomUUID();

    await db.query(
      `INSERT INTO public.workflow_dispatch_requests
           (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status, context)
         VALUES ($1, $2, 'imports', 'workflows/chunk.requested', 'import', $3, $4, 'dispatched', $5::jsonb)`,
      [
        importDispatchId,
        organization.side.tenant,
        importId,
        `sweep-import-chunk-${importDispatchId}`,
        JSON.stringify({
          planRevision: 1,
          chunk: 1,
          actorId: operatorProfileId,
        }),
      ],
    );
    await db.query("UPDATE public.posts SET comment_count = 2 WHERE id = $1", [
      idOf(organization, "public.posts"),
    ]);

    await db.query(
      `INSERT INTO private.login_link_epochs (user_id, epoch, advanced_at)
         VALUES ($1, 1, now())
         ON CONFLICT (user_id) DO UPDATE SET epoch = 1, advanced_at = now()`,
      [idOf(organization, "public.profiles", "user_id")],
    );

    await db.query(
      `INSERT INTO public.workflow_chunk_leases
           (tenant_id, subject_type, subject_id, plan_revision, chunk_key,
            dispatch_request_id, fencing_token, chunk_size, status, lease_expires_at)
         VALUES ($1, 'import', $2, 1, 1, $3, 1, 50, 'leased', clock_timestamp() + interval '1 hour')`,
      [organization.side.tenant, importId, importDispatchId],
    );
    organization.rows.set("import chunk dispatch", { id: importDispatchId });

    const fileImportId = randomUUID();
    const fileUploadId = randomUUID();
    const fileDispatchId = randomUUID();

    await db.query(
      `INSERT INTO public.imports_migration_imports
           (tenant_id, environment, id, kind, name, status, revision, created_by, retention_class)
         VALUES ($1, private.imports_environment(), $2, 'people_import', 'Sweep file import', 'draft', 1, $3, 'import_draft')`,
      [organization.side.tenant, fileImportId, organization.staff.user],
    );
    await db.query(
      `INSERT INTO public.imports_migration_uploads
           (tenant_id, environment, id, import_id, origin_import_id, operation_id, import_revision, started_by, state, file_name, file_type, file_bytes, received_bytes, profile_id, profile_version, retention_class)
         VALUES ($1, private.imports_environment(), $2, $3, $3, $4, 1, $5, 'receiving', 'sweep-file.csv', 'csv', 64, 0, 'people', '1', 'unfinished_upload')`,
      [
        organization.side.tenant,
        fileUploadId,
        fileImportId,
        randomUUID(),
        organization.staff.user,
      ],
    );
    await db.query(
      `UPDATE public.imports_migration_uploads
          SET state = 'waiting',
              file_name = NULL,
              received_bytes = 64,
              file_sha256 = $2,
              generation = '1',
              finished_at = now(),
              read_revision = 1,
              read_for = $3,
              read_actor_id = $3,
              read_assignment_id = $4,
              retention_class = 'import_file'
        WHERE id = $1`,
      [
        fileUploadId,
        fileSha,
        organization.staff.user,
        organization.staff.assignment,
      ],
    );
    await db.query(
      `UPDATE public.imports_migration_imports
          SET status = 'checking_file',
              revision = 2,
              file_id = $2,
              file_name = 'sweep-file.csv',
              file_type = 'csv',
              file_bytes = 64
        WHERE id = $1`,
      [fileImportId, fileUploadId],
    );
    await db.query(
      `INSERT INTO public.workflow_dispatch_requests
           (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status, context)
         VALUES ($1, $2, 'imports', 'workflows/chunk.requested', 'import_file', $3, $4, 'dispatched', $5::jsonb)`,
      [
        fileDispatchId,
        organization.side.tenant,
        fileUploadId,
        `sweep-import-file-${fileDispatchId}`,
        JSON.stringify({
          planRevision: 1,
          chunk: 1,
          actorId: organization.staff.user,
        }),
      ],
    );
    await db.query(
      `INSERT INTO public.workflow_chunk_leases
           (tenant_id, subject_type, subject_id, plan_revision, chunk_key,
            dispatch_request_id, fencing_token, chunk_size, status, lease_expires_at)
         VALUES ($1, 'import_file', $2, 1, 1, $3, 1, 50, 'leased', clock_timestamp() + interval '1 hour')`,
      [organization.side.tenant, fileUploadId, fileDispatchId],
    );
    organization.rows.set("import file dispatch", { id: fileDispatchId });

    const waitingImportId = randomUUID();
    const waitingDispatchId = randomUUID();

    await db.query(
      `INSERT INTO public.imports_migration_imports
           (tenant_id, environment, id, kind, name, status, revision, created_by, retention_class)
         VALUES ($1, private.imports_environment(), $2, 'people_import', 'Sweep waiting import', 'draft', 1, $3, 'import_draft')`,
      [organization.side.tenant, waitingImportId, organization.staff.user],
    );
    await db.query(
      `INSERT INTO public.imports_migration_mapping_versions
           (tenant_id, environment, import_id, version, header_row, separator, columns, confirmed, retention_class)
         VALUES ($1, private.imports_environment(), $2, 1, 1, ',', '[]'::jsonb, true, 'run_staging')`,
      [organization.side.tenant, waitingImportId],
    );
    await db.query(
      `INSERT INTO public.imports_migration_plan_revisions
           (tenant_id, environment, import_id, revision, operation_id, mapping_version, schema_version, profile_id, profile_version, row_count, content, content_sha256, retention_class)
         VALUES ($1, private.imports_environment(), $2, 1, $3, 1, 2, 'people', '1', 1, $4, encode(pg_catalog.sha256(pg_catalog.convert_to($4, 'UTF8')), 'hex'), 'run_staging')`,
      [
        organization.side.tenant,
        waitingImportId,
        randomUUID(),
        waitingPlanBody,
      ],
    );
    await db.query(
      `INSERT INTO public.imports_migration_staged_rows
           (tenant_id, environment, import_id, plan_revision, row_number, position, planned, reason_code, decision, fitted_record_ids, content, retention_class)
         VALUES ($1, private.imports_environment(), $2, 1, 1, 1, 'new', 'possible_duplicate', 'add_as_new', ARRAY[$3::uuid], '{"ordinal":1,"disposition":"proposed"}'::jsonb, 'run_staging')`,
      [
        organization.side.tenant,
        waitingImportId,
        idOf(organization, "public.donors", "party_id"),
      ],
    );
    await db.query(
      `UPDATE public.imports_migration_imports
            SET status = 'checking_file',
                revision = 2,
                file_id = $2,
                file_name = 'sweep-waiting.csv',
                file_type = 'csv',
                file_bytes = 64,
                mapping_version = 1
          WHERE id = $1`,
      [waitingImportId, idOf(organization, "private.stored_files")],
    );
    await db.query(
      `UPDATE public.imports_migration_imports
            SET status = 'ready_to_review',
                revision = 3,
                plan_revision = 1,
                last_plan_revision = 1,
                row_count = 1,
                new_count = 1,
                needs_fixing_count = 0
          WHERE id = $1`,
      [waitingImportId],
    );
    await db.query(
      `UPDATE public.imports_migration_imports
            SET status = 'waiting_to_start',
                revision = 4,
                confirmed_at = now(),
                started_at = NULL,
                confirmed_by = $2,
                acting_assignment_id = $3,
                acting_profile_id = $4,
                acting_needs = '["imports.commit"]'::jsonb,
                file_sha256 = $5,
                plan_sha256 = encode(pg_catalog.sha256(pg_catalog.convert_to($6, 'UTF8')), 'hex'),
                schema_version = 2,
                profile_id = 'people',
                profile_version = '1',
                mapped_fields = '["first_name"]'::jsonb,
                retention_class = 'run_evidence',
                finished_at = NULL,
                importing_stopped = NULL
          WHERE id = $1`,
      [
        waitingImportId,
        organization.staff.user,
        organization.staff.assignment,
        operatorProfileId,
        fileSha,
        waitingPlanBody,
      ],
    );
    await db.query(
      `INSERT INTO public.workflow_dispatch_requests
           (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status, context)
         VALUES ($1, $2, 'imports-migration', 'workflows/chunk.requested', 'import', $3, $4, 'dispatched', $5::jsonb)`,
      [
        waitingDispatchId,
        organization.side.tenant,
        waitingImportId,
        `sweep-waiting-import-${waitingDispatchId}`,
        JSON.stringify({
          planRevision: 1,
          chunk: 1,
          actorId: operatorProfileId,
        }),
      ],
    );
    organization.rows.set("import waiting dispatch", { id: waitingDispatchId });

    const heldReviewId = randomUUID();
    const heldReviewDispatchId = randomUUID();

    await db.query(
      `INSERT INTO public.workflow_dispatch_requests
           (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status, context)
         VALUES ($1, $2, 'imports-migration', 'workflows/chunk.requested', 'import_review', $3, $4, 'dispatched',
                 jsonb_build_object('planRevision', 1, 'chunk', 1, 'actorId', private.eve_actor_profile_id($5)))`,
      [
        heldReviewDispatchId,
        organization.side.tenant,
        heldReviewId,
        `workflow-chunk/import_review/${heldReviewId}/1/1`,
        organization.staff.user,
      ],
    );
    organization.rows.set("held review request", { id: heldReviewId });
    organization.rows.set("held review dispatch", { id: heldReviewDispatchId });
    nameReversalRows(organization);

    const recipientAuthRows = await db.query(
      "SELECT email FROM auth.users WHERE id = $1",
      [idOf(organization, "public.profiles", "user_id")],
    );

    const recipientEmail = z
      .object({ email: z.string() })
      .parse(recipientAuthRows.rows[0]).email;

    organization.rows.set("recipient auth email", { email: recipientEmail });

    const donorAuthRows = await db.query(
      "SELECT private.login_mailbox($1) AS email",
      [organization.donor.user],
    );

    const donorEmail = z
      .object({ email: z.string() })
      .parse(donorAuthRows.rows[0]).email;

    organization.rows.set("donor auth email", { email: donorEmail });
    seededRow(organization, "public.workflow_chunk_leases").fencing_token = 1;
  }

  await db.query("SET LOCAL session_replication_role = origin");
}

function workerGhostOf(organization: Organization): Organization {
  const ghost = ghostOf(organization);
  const domain = ghost.rows.get("public.site_domains");

  if (domain !== undefined) {
    ghost.rows.set("public.site_domains", {
      ...domain,
      generation: 999_999_999,
    });
  }

  return ghost;
}

type WorkerRoutineSetup = (
  db: pg.Client,
  organizations: { north: Organization; south: Organization },
  onCleanup: (restore: () => void) => void,
) => Promise<void>;

async function syncRefundAttemptUpdatedAt(
  db: pg.Client,
  organizations: { north: Organization; south: Organization },
  onCleanup: (restore: () => void) => void,
) {
  const northRow = seededRow(
    organizations.north,
    "public.contribution_refund_attempts",
  );

  const southRow = seededRow(
    organizations.south,
    "public.contribution_refund_attempts",
  );

  const prevNorth = northRow.updated_at;
  const prevSouth = southRow.updated_at;

  const { rows } = await db.query(
    "SELECT id, updated_at::text AS updated_at FROM public.contribution_refund_attempts WHERE id = ANY($1::uuid[])",
    [[String(northRow.id), String(southRow.id)]],
  );

  const byId = new Map(
    z
      .array(z.object({ id: z.string(), updated_at: z.string() }))
      .parse(rows)
      .map((entry) => [entry.id, entry.updated_at]),
  );

  const nextNorth = byId.get(String(northRow.id));
  const nextSouth = byId.get(String(southRow.id));

  if (nextNorth !== undefined) {
    northRow.updated_at = nextNorth;
  }

  if (nextSouth !== undefined) {
    southRow.updated_at = nextSouth;
  }

  onCleanup(() => {
    northRow.updated_at = prevNorth;
    southRow.updated_at = prevSouth;
  });
}

const setupReverseImportChunk: WorkerRoutineSetup = async (
  db,
  organizations,
) => {
  await db.query(
    "ALTER TABLE private.import_batches DISABLE TRIGGER import_batches_start_updated",
  );
  await db.query(
    "UPDATE private.import_batches SET state = 'reversing', phase = 'reverse', attempt = 1, lease_until = clock_timestamp() + interval '1 hour' WHERE id = ANY($1::uuid[])",
    [
      [
        idOf(organizations.north, "private.import_batches"),
        idOf(organizations.south, "private.import_batches"),
      ],
    ],
  );
  await db.query(
    "ALTER TABLE private.import_batches ENABLE ALWAYS TRIGGER import_batches_start_updated",
  );
};

const setupReduceDeferredDispute: WorkerRoutineSetup = async (db) => {
  await db.query(
    `UPDATE public.stripe_connect_events
        SET process_attempts = 1,
            processing_status = 'processed',
            processing_outcome = '{"dispute_attempt":1}'::jsonb`,
  );
};

const setupRecordMailSuppressionAudit: WorkerRoutineSetup = async (db) => {
  await db.query("UPDATE public.email_send_logs SET status = 'suppressed'");
};

const setupEnsureRoutingReview: WorkerRoutineSetup = async (db) => {
  await db.query("DELETE FROM public.support_inbound_routing_reviews");
};

const setupAnsweredInbox: WorkerRoutineSetup = async (db, organizations) => {
  const messageId = "<sweep-answered-message@example.test>";

  for (const organization of [organizations.north, organizations.south]) {
    await db.query(
      `UPDATE public.support_messages
          SET email_headers = jsonb_build_object('messageId', $2::text)
        WHERE id = $1`,
      [idOf(organization, "public.support_messages"), messageId],
    );
    await db.query(
      "UPDATE public.email_inbound_messages SET in_reply_to_header = $2 WHERE id = $1",
      [idOf(organization, "public.email_inbound_messages"), messageId],
    );
  }
};

const setupReleaseInboundDispatch: WorkerRoutineSetup = async (
  db,
  organizations,
) => {
  for (const organization of [organizations.north, organizations.south]) {
    await db.query(
      "UPDATE public.email_inbound_messages SET initial_dispatch_request_id = $2 WHERE id = $1",
      [
        idOf(organization, "public.email_inbound_messages"),
        idOf(organization, "public.workflow_dispatch_requests"),
      ],
    );
  }
};

const setupRouteInboundDispatch: WorkerRoutineSetup = async (
  db,
  organizations,
  onCleanup,
) => {
  await setupReleaseInboundDispatch(db, organizations, onCleanup);
  await releaseKeptMail(db);
};

const setupReviewInboundDispatch: WorkerRoutineSetup = async (
  db,
  organizations,
  onCleanup,
) => {
  await setupEnsureRoutingReview(db, organizations, onCleanup);
  await setupReleaseInboundDispatch(db, organizations, onCleanup);
};

const setupRecordRoutingFailure: WorkerRoutineSetup = async (
  db,
  organizations,
  onCleanup,
) => {
  await setupReviewInboundDispatch(db, organizations, onCleanup);

  for (const organization of [organizations.north, organizations.south]) {
    await db.query(
      `UPDATE public.email_inbound_messages
          SET body_retrieval_status = 'available',
              support_message_id = NULL,
              routing_failure_dispatch_id = NULL
        WHERE id = $1`,
      [idOf(organization, "public.email_inbound_messages")],
    );
  }
};

const setupEditImportProblemRows: WorkerRoutineSetup = async (
  db,
  organizations,
) => {
  await db.query(
    `ALTER TABLE public.imports_migration_imports
       DISABLE TRIGGER imports_migration_imports_guard,
       DISABLE TRIGGER imports_migration_imports_status_forward_only`,
  );
  await db.query(
    `ALTER TABLE public.imports_migration_staged_rows
       DISABLE TRIGGER imports_migration_staged_rows_no_mutate`,
  );

  for (const organization of [organizations.north, organizations.south]) {
    const importId = idOf(organization, "public.imports_migration_imports");
    await db.query(
      `UPDATE public.imports_migration_imports
          SET status = 'ready_to_review',
              retention_class = 'import_draft',
              revision = 1,
              plan_revision = 1,
              confirmed_by = NULL,
              confirmed_at = NULL,
              acting_profile_id = NULL,
              acting_assignment_id = NULL,
              acting_needs = NULL,
              file_sha256 = NULL,
              plan_sha256 = NULL,
              schema_version = NULL,
              profile_id = NULL,
              profile_version = NULL,
              mapped_fields = NULL,
              started_at = NULL,
              writing_token = NULL,
              handed_out_to = 0,
              written_count = 0,
              not_written_count = 0,
              finished_at = NULL
        WHERE id = $1`,
      [importId],
    );
    await db.query(
      `UPDATE public.imports_migration_staged_rows
          SET planned = 'needs_fixing',
              content = '{"ordinal":2,"disposition":"needs_correction"}'::jsonb
        WHERE tenant_id = $1
          AND environment = private.imports_environment()
          AND import_id = $2
          AND plan_revision = 1
          AND row_number = 2`,
      [organization.side.tenant, importId],
    );
  }

  await db.query(
    `ALTER TABLE public.imports_migration_staged_rows
       ENABLE ALWAYS TRIGGER imports_migration_staged_rows_no_mutate`,
  );
  await db.query(
    `ALTER TABLE public.imports_migration_imports
       ENABLE ALWAYS TRIGGER imports_migration_imports_guard,
       ENABLE ALWAYS TRIGGER imports_migration_imports_status_forward_only`,
  );
};

const setupReadImportCellEdits: WorkerRoutineSetup = async (
  db,
  organizations,
) => {
  await db.query(
    `ALTER TABLE public.imports_migration_imports
       DISABLE TRIGGER imports_migration_imports_guard,
       DISABLE TRIGGER imports_migration_imports_status_forward_only`,
  );

  for (const organization of [organizations.north, organizations.south]) {
    const importId = idOf(organization, "public.imports_migration_imports");
    const dispatchId = idOf(organization, "import chunk dispatch");
    await db.query(
      `UPDATE public.workflow_dispatch_requests
          SET subject_type = 'import_plan'
        WHERE id = $1`,
      [dispatchId],
    );
    await db.query(
      `UPDATE public.workflow_chunk_leases
          SET subject_type = 'import_plan'
        WHERE dispatch_request_id = $1`,
      [dispatchId],
    );
    await db.query(
      `UPDATE public.imports_migration_imports
          SET status = 'checking_file',
              retention_class = 'import_draft',
              plan_revision = NULL,
              plan_started_at = NULL,
              row_count = NULL,
              new_count = NULL,
              needs_fixing_count = NULL,
              needs_decision_count = NULL,
              fill_in_count = NULL,
              no_change_count = NULL,
              kept_count = NULL,
              left_out_count = NULL,
              held_count = NULL,
              update_count = NULL,
              confirmed_by = NULL,
              confirmed_at = NULL,
              acting_profile_id = NULL,
              acting_assignment_id = NULL,
              acting_needs = NULL,
              file_sha256 = NULL,
              plan_sha256 = NULL,
              schema_version = NULL,
              profile_id = NULL,
              profile_version = NULL,
              mapped_fields = NULL,
              started_at = NULL,
              finished_at = NULL,
              importing_stopped = NULL,
              writing_token = NULL,
              handed_out_to = 0,
              written_count = 0,
              not_written_count = 0,
              checking_revision = 1,
              checking_operation_id = $5,
              checking_profile_id = $2,
              checking_actor_id = $3,
              checking_assignment_id = $4,
              checking_started_at = now(),
              checking_stopped = NULL,
              reviewed_plan_revision = 1
        WHERE id = $1`,
      [
        importId,
        idOf(organization, "operator profile"),
        organization.staff.user,
        organization.staff.assignment,
        randomUUID(),
      ],
    );
    await db.query(
      `WITH edit AS (
         INSERT INTO public.imports_migration_plan_edits
           (tenant_id, environment, import_id, revision, row_number, column_number, file_id,
            plan_revision, edit_kind, actor_id, operation_id, retention_class)
         VALUES ($1, private.imports_environment(), $2, 1, 2, 1, $3, 1, 'fix', $4, $5, 'run_evidence')
       )
       INSERT INTO public.imports_migration_plan_edit_values
         (tenant_id, environment, import_id, revision, row_number, column_number,
          old_value, new_value, cell_change_digest, retention_class)
       VALUES ($1, private.imports_environment(), $2, 1, 2, 1, 'old', $6,
               encode(pg_catalog.sha256(pg_catalog.convert_to($6, 'UTF8')), 'hex'),
               'plan_edit_cell_values')`,
      [
        organization.side.tenant,
        importId,
        idOf(organization, "private.stored_files"),
        organization.staff.user,
        randomUUID(),
        `${organization.marker}-cell`,
      ],
    );
  }

  await db.query(
    `ALTER TABLE public.imports_migration_imports
       ENABLE ALWAYS TRIGGER imports_migration_imports_guard,
       ENABLE ALWAYS TRIGGER imports_migration_imports_status_forward_only`,
  );
};

const setupReadImportFileValues: WorkerRoutineSetup = async (
  db,
  organizations,
) => {
  await db.query(
    `ALTER TABLE public.imports_migration_imports
       DISABLE TRIGGER imports_migration_imports_guard`,
  );

  for (const organization of [organizations.north, organizations.south]) {
    await db.query(
      `UPDATE public.imports_migration_imports
          SET file_id = $2,
              file_name = $3
        WHERE id = $1`,
      [
        idOf(organization, "public.imports_migration_imports"),
        idOf(organization, "public.imports_migration_uploads"),
        `${organization.marker}-upload.csv`,
      ],
    );
  }

  await db.query(
    `ALTER TABLE public.imports_migration_imports
       ENABLE ALWAYS TRIGGER imports_migration_imports_guard`,
  );
};

const setupSettleImportStop: WorkerRoutineSetup = async (db, organizations) => {
  for (const organization of [organizations.north, organizations.south]) {
    await db.query(
      `UPDATE public.imports_migration_imports
          SET status = 'stopping',
              importing_stopped = 'authority_lost'
        WHERE id = $1`,
      [idOf(organization, "public.imports_migration_imports")],
    );
  }
};

const IMPORT_GUARDS = [
  ["public.imports_migration_imports", "imports_migration_imports_guard"],
  [
    "public.imports_migration_imports",
    "imports_migration_imports_status_forward_only",
  ],
  [
    "public.imports_migration_mapping_versions",
    "imports_migration_mapping_versions_no_mutate",
  ],
  [
    "public.imports_migration_plan_revisions",
    "imports_migration_plan_revisions_no_mutate",
  ],
  [
    "public.imports_migration_staged_rows",
    "imports_migration_staged_rows_fitted_no_mutate",
  ],
  [
    "public.imports_migration_staged_rows",
    "imports_migration_staged_rows_no_mutate",
  ],
] as const;

async function withoutImportGuards(db: pg.Client, work: () => Promise<void>) {
  for (const [table, trigger] of IMPORT_GUARDS) {
    await db.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
  }

  await work();

  for (const [table, trigger] of IMPORT_GUARDS) {
    await db.query(`ALTER TABLE ${table} ENABLE ALWAYS TRIGGER ${trigger}`);
  }
}

async function switchOnSweepImports(db: pg.Client, organization: Organization) {
  await db.query(
    `INSERT INTO public.imports_migration_switch_changes
         (tenant_id, environment, target, revision, was_on, is_on, checked_gates, operator_id, retention_class)
       VALUES (
         $1,
         private.imports_environment(),
         'people_import',
         COALESCE(
           (SELECT max(revision)
              FROM public.imports_migration_switch_changes
             WHERE tenant_id = $1
               AND environment = private.imports_environment()
               AND target = 'people_import'),
           0
         ) + 1,
         false,
         true,
         ARRAY['sweep'],
         $2,
         'run_evidence'
       )`,
    [organization.side.tenant, organization.operator.user],
  );
}

async function reopenSweepImport(db: pg.Client, organization: Organization) {
  await db.query(
    `UPDATE public.imports_migration_imports
        SET status = 'ready_to_review',
            retention_class = 'import_draft',
            revision = 1,
            file_id = $2,
            file_name = $3,
            mapping_version = 1,
            plan_revision = 1,
            reviewed_plan_revision = 1,
            confirmed_at = NULL,
            confirmed_by = NULL,
            acting_profile_id = NULL,
            acting_assignment_id = NULL,
            acting_needs = NULL,
            file_sha256 = NULL,
            plan_sha256 = NULL,
            schema_version = NULL,
            profile_id = NULL,
            profile_version = NULL,
            mapped_fields = NULL,
            started_at = NULL,
            writing_token = NULL,
            handed_out_to = 0,
            written_count = 0,
            not_written_count = 0,
            finished_at = NULL
      WHERE id = $1`,
    [
      idOf(organization, "public.imports_migration_imports"),
      idOf(organization, "public.imports_migration_uploads"),
      `${organization.marker}-upload.csv`,
    ],
  );
}

const setupReadImportOptionValues: WorkerRoutineSetup = async (
  db,
  organizations,
) => {
  await withoutImportGuards(db, async () => {
    for (const organization of [organizations.north, organizations.south]) {
      const importId = idOf(organization, "public.imports_migration_imports");

      const planContent = JSON.stringify({
        schemaVersion: 2,
        rowCount: 2,
        sourceRef: idOf(organization, "public.imports_migration_uploads"),
        use: { fields: [{ key: "status", kind: "option" }] },
      });

      const rowContent = JSON.stringify({
        ordinal: 2,
        disposition: "proposed",
        option_groups: { "1": "grp-1" },
        file_cells: [
          {
            column: 1,
            field: "status",
            value: `${organization.marker}-option`,
          },
        ],
      });

      await reopenSweepImport(db, organization);
      await db.query(
        `UPDATE public.imports_migration_mapping_versions
            SET columns = '[{"column":1,"field":"status"}]'::jsonb,
                confirmed = true
          WHERE tenant_id = $1
            AND environment = private.imports_environment()
            AND import_id = $2
            AND version = 1`,
        [organization.side.tenant, importId],
      );
      await db.query(
        `UPDATE public.imports_migration_plan_revisions
            SET content = $3,
                content_sha256 = encode(
                  pg_catalog.sha256(pg_catalog.convert_to($3, 'UTF8')),
                  'hex'
                )
          WHERE tenant_id = $1
            AND environment = private.imports_environment()
            AND import_id = $2
            AND revision = 1`,
        [organization.side.tenant, importId, planContent],
      );
      await db.query(
        `UPDATE public.imports_migration_staged_rows
            SET content = $3::jsonb
          WHERE tenant_id = $1
            AND environment = private.imports_environment()
            AND import_id = $2
            AND plan_revision = 1
            AND row_number = 2`,
        [organization.side.tenant, importId, rowContent],
      );
    }
  });
};

const setupDecideImportAddressHolder: WorkerRoutineSetup = async (
  db,
  organizations,
) => {
  await withoutImportGuards(db, async () => {
    for (const organization of [organizations.north, organizations.south]) {
      await reopenSweepImport(db, organization);
      await switchOnSweepImports(db, organization);
      await db.query(
        `UPDATE public.imports_migration_staged_rows
            SET planned = 'needs_decision',
                reason_code = NULL,
                decision = NULL,
                fitted_record_ids = NULL,
                address_key = encode(pg_catalog.sha256(pg_catalog.convert_to($2, 'UTF8')), 'hex'),
                address_role = 'open',
                address_revision = 1
          WHERE import_id = $1
            AND plan_revision = 1`,
        [
          idOf(organization, "public.imports_migration_imports"),
          `${organization.marker}@example.test`,
        ],
      );
    }
  });
};

async function seedSweepHeldImports(
  db: pg.Client,
  organizations: { north: Organization; south: Organization },
  {
    heldRow,
    finishedDaysAgo,
    switchOn,
    markDispatchArea,
  }: {
    heldRow: number;
    finishedDaysAgo: number;
    switchOn: boolean;
    markDispatchArea: boolean;
  },
) {
  await withoutImportGuards(db, async () => {
    for (const organization of [organizations.north, organizations.south]) {
      const importId = idOf(organization, "public.imports_migration_imports");
      const partyId = idOf(organization, "public.donors", "party_id");

      const rowContent = JSON.stringify({
        ordinal: heldRow,
        disposition: "proposed",
        cells: [
          {
            column: 1,
            field: "first_name",
            value: `${organization.marker}-held`,
          },
        ],
        effects: [
          { field: "first_name", value: `${organization.marker}-held` },
        ],
      });

      if (markDispatchArea) {
        await db.query(
          `UPDATE public.workflow_dispatch_requests
              SET product_area = 'imports-migration'
            WHERE id = $1`,
          [idOf(organization, "import chunk dispatch")],
        );
      }

      await db.query(
        `UPDATE public.imports_migration_imports
            SET status = 'needs_attention',
                plan_revision = 1,
                new_count = 1,
                held_count = 1,
                expired_count = 0,
                reviewed_count = 0,
                review_left_out_count = 0,
                plan_started_at = now() - make_interval(days => ($2::integer + 1)),
                confirmed_at = now() - make_interval(days => ($2::integer + 1)),
                started_at = now() - make_interval(days => ($2::integer + 1)),
                first_finished_at = now() - make_interval(days => $2::integer),
                finished_at = now() - make_interval(days => $2::integer),
                importing_stopped = NULL
          WHERE id = $1`,
        [importId, finishedDaysAgo],
      );
      await db.query(
        `UPDATE public.imports_migration_staged_rows
            SET planned = 'held',
                reason_code = NULL,
                decision = NULL,
                fitted_record_ids = NULL,
                record_id = NULL,
                content = $3::jsonb
          WHERE tenant_id = $1
            AND environment = private.imports_environment()
            AND import_id = $2
            AND plan_revision = 1
            AND row_number = $4`,
        [organization.side.tenant, importId, rowContent, heldRow],
      );
      await db.query(
        `INSERT INTO public.imports_migration_held_rows
           (tenant_id, environment, import_id, plan_revision, row_number,
            record_id, record_revision, state, prepared_by, retention_class)
         VALUES ($1, private.imports_environment(), $2, 1, $5, $3, 'r1', 'held', $4, 'run_staging')
         ON CONFLICT (tenant_id, environment, import_id, plan_revision, row_number)
         DO UPDATE SET record_id = EXCLUDED.record_id, state = 'held'`,
        [
          organization.side.tenant,
          importId,
          partyId,
          organization.staff.user,
          heldRow,
        ],
      );

      if (switchOn) {
        await switchOnSweepImports(db, organization);
      }
    }
  });
}

const setupExpireHeldImportRows: WorkerRoutineSetup = async (
  db,
  organizations,
) => {
  await seedSweepHeldImports(db, organizations, {
    heldRow: 1,
    finishedDaysAgo: 40,
    switchOn: false,
    markDispatchArea: true,
  });
};

const setupReadHeldImportRows: WorkerRoutineSetup = async (
  db,
  organizations,
) => {
  await seedSweepHeldImports(db, organizations, {
    heldRow: 1,
    finishedDaysAgo: 1,
    switchOn: false,
    markDispatchArea: false,
  });
};

const setupLeaveOutHeldImportRow: WorkerRoutineSetup = async (
  db,
  organizations,
) => {
  await seedSweepHeldImports(db, organizations, {
    heldRow: 1,
    finishedDaysAgo: 1,
    switchOn: true,
    markDispatchArea: false,
  });
};

async function endSweepImportBatches(
  db: pg.Client,
  organization: Organization,
) {
  await db.query(
    `UPDATE private.import_batches
        SET state = 'committed',
            phase = NULL
      WHERE tenant_id = $1
        AND state IN ('committing', 'reversing', 'paused')`,
    [organization.side.tenant],
  );
}

const setupBringInHeldImportRow: WorkerRoutineSetup = async (
  db,
  organizations,
) => {
  await seedSweepHeldImports(db, organizations, {
    heldRow: 2,
    finishedDaysAgo: 1,
    switchOn: true,
    markDispatchArea: false,
  });
  await withoutImportGuards(db, async () => {
    await db.query("SET LOCAL session_replication_role = replica");

    for (const organization of [organizations.north, organizations.south]) {
      await endSweepImportBatches(db, organization);
      await db.query(
        `UPDATE public.imports_migration_imports
            SET status = 'stopped',
                importing_stopped = 'stopped_by_person',
                finished_at = now()
          WHERE tenant_id = $1
            AND status = 'waiting_to_start'`,
        [organization.side.tenant],
      );
    }

    await db.query("SET LOCAL session_replication_role = origin");
  });
};

const setupOpenHeldReview =
  ({ isHandedOut }: { isHandedOut: boolean }): WorkerRoutineSetup =>
  async (db, organizations) => {
    await seedSweepHeldImports(db, organizations, {
      heldRow: 2,
      finishedDaysAgo: 1,
      switchOn: true,
      markDispatchArea: false,
    });

    for (const organization of [organizations.north, organizations.south]) {
      const importId = idOf(organization, "public.imports_migration_imports");
      const reviewId = idOf(organization, "held review request");

      await db.query(
        `INSERT INTO public.imports_migration_held_review_requests
             (tenant_id, environment, operation_id, request_id, import_id, plan_revision, import_revision,
              actor_id, profile_id, assignment_id, asked_at, rows, refused, retention_class)
           SELECT i.tenant_id, i.environment, $3, $2, i.id, 1, i.revision, $4, private.eve_actor_profile_id($4), $5, now(),
                  '{2}', '{}', 'run_evidence'
             FROM public.imports_migration_imports AS i
            WHERE i.id = $1`,
        [
          importId,
          reviewId,
          randomUUID(),
          organization.staff.user,
          organization.staff.assignment,
        ],
      );
      await db.query(
        `UPDATE public.imports_migration_held_rows
            SET review_request_id = $2,
                review_changes = '[{"field":"first_name","kept":false,"result":"Sweep"}]'::jsonb,
                review_household_rows = 0
          WHERE import_id = $1`,
        [importId, reviewId],
      );
      await db.query(
        `INSERT INTO public.workflow_chunk_leases
             (tenant_id, subject_type, subject_id, plan_revision, chunk_key,
              dispatch_request_id, fencing_token, chunk_size, status, lease_expires_at)
           VALUES ($1, 'import_review', $2, 1, 1, $3, 1, 1, 'leased', clock_timestamp() + interval '1 hour')`,
        [
          organization.side.tenant,
          reviewId,
          idOf(organization, "held review dispatch"),
        ],
      );

      if (isHandedOut) {
        await db.query(
          "UPDATE public.imports_migration_held_rows SET review_handed_out = true WHERE import_id = $1",
          [importId],
        );
      }
    }
  };

const setupWaitingHeldReview = setupOpenHeldReview({ isHandedOut: false });

const setupHandedOutHeldReview = setupOpenHeldReview({ isHandedOut: true });

const setupMailDeliveryRepair: WorkerRoutineSetup = async (db) => {
  await db.query("SET LOCAL session_replication_role = replica");
  await db.query(
    `UPDATE public.email_send_logs
        SET status = 'sent',
            sent_at = COALESCE(sent_at, now()),
            purpose = 'receipt',
            source_kind = 'staged_gift',
            source_id = staged_gift_id
      WHERE staged_gift_id IS NOT NULL`,
  );
  await db.query(
    `UPDATE public.staged_gifts
        SET receipt_status = 'pending',
            receipt_send_log_id = NULL,
            last_error_code = NULL`,
  );
  await db.query("SET LOCAL session_replication_role = origin");
};

function setZeroSiteGeneration(
  organizations: { north: Organization; south: Organization },
  onCleanup: (restore: () => void) => void,
) {
  const northDomain = seededRow(organizations.north, "public.site_domains");
  const southDomain = seededRow(organizations.south, "public.site_domains");
  const prevNorth = northDomain.generation;
  const prevSouth = southDomain.generation;

  northDomain.generation = 0;
  southDomain.generation = 0;

  onCleanup(() => {
    northDomain.generation = prevNorth;
    southDomain.generation = prevSouth;
  });
}

async function finishSweepRunningImport(
  db: pg.Client,
  organization: Organization,
) {
  const importId = idOf(organization, "public.imports_migration_imports");

  await db.query(
    `INSERT INTO public.imports_migration_row_outcomes
         (tenant_id, environment, import_id, row_number, outcome, added_record_id, retention_class)
       VALUES ($1, private.imports_environment(), $2, 2, 'added', $3, 'run_evidence')
       ON CONFLICT (tenant_id, environment, import_id, row_number) DO NOTHING`,
    [
      organization.side.tenant,
      importId,
      idOf(organization, "public.donors", "party_id"),
    ],
  );
  await db.query(
    `UPDATE public.imports_migration_imports
        SET status = 'done',
            written_count = new_count,
            importing_stopped = NULL,
            finished_at = now()
      WHERE tenant_id = $1
        AND status = 'importing'`,
    [organization.side.tenant],
  );
}

const setupStartWaitingImport: WorkerRoutineSetup = async (
  db,
  organizations,
) => {
  await db.query("SET LOCAL session_replication_role = replica");

  for (const organization of [organizations.north, organizations.south]) {
    await finishSweepRunningImport(db, organization);
    await endSweepImportBatches(db, organization);
    await db.query(
      `UPDATE public.workflow_dispatch_requests
          SET lease_expires_at = NULL
        WHERE tenant_id = $1
          AND id <> $2`,
      [organization.side.tenant, idOf(organization, "import waiting dispatch")],
    );
    await switchOnSweepImports(db, organization);
  }

  await db.query("SET LOCAL session_replication_role = origin");
};

const setupRequestWaitingImport: WorkerRoutineSetup = async (
  db,
  organizations,
) => {
  await db.query("SET LOCAL session_replication_role = replica");

  for (const organization of [organizations.north, organizations.south]) {
    await finishSweepRunningImport(db, organization);
    await db.query(
      `UPDATE public.workflow_dispatch_requests
          SET status = 'dead_letter',
              lease_expires_at = NULL
        WHERE id = $1`,
      [idOf(organization, "import waiting dispatch")],
    );
  }

  await db.query("SET LOCAL session_replication_role = origin");
};

const setupIssueAccountClaimAfterLink: WorkerRoutineSetup = async (
  db,
  organizations,
  onCleanup,
) => {
  setZeroSiteGeneration(organizations, onCleanup);
  await db.query("SET LOCAL session_replication_role = replica");

  for (const organization of [organizations.north, organizations.south]) {
    const recipientUserId = idOf(organization, "public.profiles", "user_id");
    const donorId = idOf(organization, "public.donors");
    const partyId = idOf(organization, "public.donors", "party_id");
    const email = `sweep-claim-${organization.marker.toLowerCase()}@example.test`;

    await db.query(
      `UPDATE auth.users
          SET email = $2,
              email_confirmed_at = COALESCE(email_confirmed_at, now())
        WHERE id = $1`,
      [recipientUserId, email],
    );
    await db.query("DELETE FROM authz.platform_operators WHERE user_id = $1", [
      recipientUserId,
    ]);
    await db.query(
      `DELETE FROM public.account_links
        WHERE tenant_id = $1 AND (user_id = $2 OR party_id = $3)`,
      [organization.side.tenant, recipientUserId, partyId],
    );
    await db.query(
      `DELETE FROM public.donation_intake_contacts
        WHERE tenant_id = $1
          AND donation_id IN (
            SELECT id FROM public.donations WHERE tenant_id = $1 AND donor_id = $2
          )`,
      [organization.side.tenant, donorId],
    );
    await db.query("UPDATE public.donors SET email = $2 WHERE id = $1", [
      donorId,
      email,
    ]);
    await db.query(
      `INSERT INTO private.donor_email_provenance
           (tenant_id, donor_id, email_source, email_revision)
         VALUES ($1, $2, 'giver', 1)
         ON CONFLICT (tenant_id, donor_id)
         DO UPDATE SET email_source = 'giver', email_revision = 1`,
      [organization.side.tenant, donorId],
    );
    await db.query(
      `UPDATE public.account_claim_requests
          SET donor_id = $2,
              requested_by = $3,
              email = $4,
              status = 'pending',
              token_sha256 = NULL,
              token_expires_at = NULL,
              token_redeemed_at = NULL
        WHERE id = $1`,
      [
        idOf(organization, "public.account_claim_requests"),
        donorId,
        recipientUserId,
        email,
      ],
    );
    await db.query(
      `UPDATE public.protected_action_links
          SET surface = 'donor_account',
              kind = 'registration',
              names_giving_history = true,
              status = 'opened',
              expires_at = created_at + interval '1 hour',
              name_generation = 0,
              host = private.protected_link_host(tenant_id, 0, 'donor_account'),
              recipient_user_id = $2,
              recipient_epoch = private.login_link_epoch($2),
              recipient_email_normalized = public.normalize_email($3)
        WHERE id = $1`,
      [
        idOf(organization, "public.protected_action_links"),
        recipientUserId,
        email,
      ],
    );
  }

  await db.query("SET LOCAL session_replication_role = origin");
};

async function setupDonorAccountZone(db: pg.Client) {
  await db.query(
    `INSERT INTO private.core_surface_hosts (surface, host, account_zone)
     VALUES ('donor_account', 'shared.sweep.test', 'give.sweep.test')
     ON CONFLICT (surface) DO UPDATE SET account_zone = excluded.account_zone`,
  );
}

function setupSignInLink(status: "issued" | "redeemed"): WorkerRoutineSetup {
  return async (db, organizations) => {
    await setupDonorAccountZone(db);

    for (const organization of [organizations.north, organizations.south]) {
      const user = idOf(organization, "public.profiles", "user_id");
      await db.query(
        "UPDATE auth.users SET email_confirmed_at = clock_timestamp() WHERE id = $1",
        [user],
      );
      await db.query(
        `UPDATE public.protected_action_links
            SET kind = 'sign_in', surface = 'donor_account',
                host = private.donor_account_host(tenant_id), name_generation = 0,
                recipient_user_id = NULL, recipient_epoch = 0,
                recipient_email_normalized = private.login_confirmed_email($2),
                status = $3, code_digest = decode(repeat('42', 32), 'hex'),
                expires_at = created_at + interval '1 hour',
                redeemed_at = CASE WHEN $3 = 'redeemed' THEN clock_timestamp() END,
                landing_digest = CASE WHEN $3 = 'redeemed' THEN landing_digest END,
                landing_expires_at = CASE WHEN $3 = 'redeemed' THEN landing_expires_at END
          WHERE id = $1`,
        [idOf(organization, "public.protected_action_links"), user, status],
      );
    }
  };
}

const setupBeginLoginConfirmation: WorkerRoutineSetup = async (
  db,
  organizations,
  onCleanup,
) => {
  setZeroSiteGeneration(organizations, onCleanup);
  await db.query("SET LOCAL session_replication_role = replica");

  for (const organization of [organizations.north, organizations.south]) {
    const recipientUserId = idOf(organization, "public.profiles", "user_id");

    const leaseToken = idOf(
      organization,
      "public.eve_notification_records",
      "lease_token",
    );

    await db.query(
      `UPDATE auth.users
          SET email_confirmed_at = NULL,
              encrypted_password = ''
        WHERE id = $1`,
      [recipientUserId],
    );
    await db.query(
      `UPDATE public.protected_action_links
          SET surface = 'donor_account',
              kind = 'registration',
              status = 'redeemed',
              expires_at = created_at + interval '1 hour',
              seal_version = 2,
              sealed_credential = decode('01020304', 'hex'),
              name_generation = 0,
              host = private.protected_link_host(tenant_id, 0, 'donor_account'),
              recipient_user_id = $2,
              recipient_epoch = private.login_link_epoch($2)
        WHERE id = $1`,
      [idOf(organization, "public.protected_action_links"), recipientUserId],
    );
    await db.query(
      `INSERT INTO private.link_issuance_leases (account_digest, token, expires_at)
         VALUES (
           encode(pg_catalog.sha256(pg_catalog.convert_to('login-password:' || $1, 'UTF8')), 'hex'),
           $2::uuid,
           clock_timestamp() + interval '1 hour'
         )
         ON CONFLICT (account_digest)
         DO UPDATE SET token = EXCLUDED.token, expires_at = EXCLUDED.expires_at`,
      [recipientUserId, leaseToken],
    );
  }

  await db.query("SET LOCAL session_replication_role = origin");
};

const setupOpenLoginConfirmation: WorkerRoutineSetup = async (
  db,
  organizations,
  onCleanup,
) => {
  setZeroSiteGeneration(organizations, onCleanup);
  await db.query("SET LOCAL session_replication_role = replica");

  for (const organization of [organizations.north, organizations.south]) {
    const recipientUserId = idOf(organization, "public.profiles", "user_id");
    const linkId = idOf(organization, "public.protected_action_links");

    await db.query(
      `UPDATE auth.users
          SET email_confirmed_at = clock_timestamp() - interval '1 minute',
              last_sign_in_at = clock_timestamp() - interval '30 seconds',
              encrypted_password = ''
        WHERE id = $1`,
      [recipientUserId],
    );
    await db.query(
      `UPDATE public.protected_action_links
          SET surface = 'donor_account',
              kind = 'registration',
              status = 'redeemed',
              expires_at = created_at + interval '1 hour',
              seal_version = 2,
              name_generation = 0,
              host = private.protected_link_host(tenant_id, 0, 'donor_account'),
              recipient_user_id = $2,
              recipient_epoch = private.login_link_epoch($2),
              recipient_email_normalized = private.login_confirmed_email($2),
              sealed_credential = decode('01020304', 'hex')
        WHERE id = $1`,
      [linkId, recipientUserId],
    );
    await db.query(
      `INSERT INTO private.login_confirmation_attempts (user_id, link_id, started_at, confirm_before)
         VALUES ($1, $2, clock_timestamp() - interval '5 minutes', clock_timestamp() + interval '5 minutes')
         ON CONFLICT (user_id)
         DO UPDATE SET link_id = EXCLUDED.link_id, started_at = EXCLUDED.started_at, confirm_before = EXCLUDED.confirm_before`,
      [recipientUserId, linkId],
    );
  }

  await db.query("SET LOCAL session_replication_role = origin");
};

const setupUnconfirmedRecipient: WorkerRoutineSetup = async (
  db,
  organizations,
) => {
  for (const organization of [organizations.north, organizations.south]) {
    await db.query(
      "UPDATE auth.users SET email_confirmed_at = NULL WHERE id = $1",
      [idOf(organization, "public.profiles", "user_id")],
    );
  }
};

const setupMailFrozenSettleAfter: WorkerRoutineSetup = async (
  db,
  organizations,
) => {
  await db.query("SET LOCAL session_replication_role = replica");

  for (const organization of [organizations.north, organizations.south]) {
    const sendLogId = idOf(organization, "receipt delivery");

    await db.query(
      `UPDATE public.email_send_logs
          SET status = 'submitting',
              claimed_at = clock_timestamp() - interval '1 minute',
              resend_message_id = NULL
        WHERE id = $1`,
      [sendLogId],
    );
    await db.query(
      `INSERT INTO private.mail_frozen_messages (
         id,
         tenant_id,
         send_log_id,
         environment,
         envelope_version,
         artifact_version,
         renderer_version,
         request_sha256,
         recipient_ref,
         profile_ref,
         connection_sha256,
         credential_sha256,
         key_id,
         sealed,
         calls,
         answered,
         unanswered,
         created_at,
         expires_at
       )
       VALUES (
         gen_random_uuid(),
         $1,
         $2,
         'test',
         'env@1',
         'art@1',
         'ren@1',
         repeat('a', 64),
         'donor:1',
         'profile:1',
         repeat('b', 64),
         repeat('c', 64),
         'k1',
         'v1:sweep',
         1,
         0,
         0,
         clock_timestamp(),
         clock_timestamp() + interval '1 hour'
       )
       ON CONFLICT (tenant_id, send_log_id)
       DO UPDATE SET
         sealed = EXCLUDED.sealed,
         purged_at = NULL,
         calls = 1,
         answered = 0,
         unanswered = 0,
         last_answer = NULL,
         expires_at = EXCLUDED.expires_at,
         retry_delay_ms = NULL`,
      [organization.side.tenant, sendLogId],
    );
  }

  await db.query("SET LOCAL session_replication_role = origin");
};

const setupSettlementRead: WorkerRoutineSetup = async (db, organizations) => {
  for (const organization of [organizations.north, organizations.south]) {
    await db.query(
      `UPDATE private.settlement_accounts
          SET ticket = $2, lease_until = clock_timestamp() + interval '2 minutes'
        WHERE id = $1 AND tenant_id = $3`,
      [
        idOf(organization, "private.settlement_accounts"),
        idOf(organization, "settlement read"),
        organization.side.tenant,
      ],
    );
  }
};

const setupFieldAccountGiftWork: WorkerRoutineSetup = async (
  db,
  organizations,
) => {
  await db.query(`CREATE OR REPLACE FUNCTION private.field_accounts_started_at(
    p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
    OUT started_at timestamptz, OUT cutover_zone text)
    RETURNS record LANGUAGE sql STABLE SET search_path='' AS $$
    SELECT '2020-01-01'::timestamptz, 'UTC'::text $$`);

  for (const organization of [organizations.north, organizations.south]) {
    await db.query(
      `INSERT INTO private.field_account_gift_work
         (tenant_id, posted_gift_id, reason, attempted_at, next_attempt)
       VALUES ($1, $2, 'link_busy', now() - interval '1 hour', now() - interval '1 hour')
       ON CONFLICT (posted_gift_id) DO NOTHING`,
      [organization.side.tenant, idOf(organization, "public.posted_gifts")],
    );
  }
};

function withClosureCode(proved: boolean): WorkerRoutineSetup {
  return async (db, organizations) => {
    for (const organization of [organizations.north, organizations.south]) {
      await db.query(
        `INSERT INTO private.closure_codes (user_id, session_id, code_digest, proved_at)
         VALUES ($1, $2, $3, CASE WHEN $4 THEN clock_timestamp() END)`,
        [
          organization.staff.user,
          idOf(organization, "staff session"),
          Buffer.alloc(32, 3),
          proved,
        ],
      );
    }
  };
}

const WORKER_CALL_SETUP = new Map<string, WorkerRoutineSetup>(
  Object.entries({
    ...REVERSAL_CALL_SETUPS,
    ...RECEIVING_CALL_SETUP,
    "public.advance_contribution_refund_attempt": async (
      db,
      organizations,
      onCleanup,
    ) => {
      await db.query(
        `UPDATE public.contribution_refund_attempts
            SET state = 'claimed',
                claimed_at = now(),
                recovery_context = '{"approvalId":null}'::jsonb`,
      );

      await syncRefundAttemptUpdatedAt(db, organizations, onCleanup);
    },
    "public.bring_in_held_import_row": setupBringInHeldImportRow,
    "public.begin_login_confirmation": setupBeginLoginConfirmation,
    "public.prove_closure_code": withClosureCode(false),
    "public.close_account": withClosureCode(true),
    "public.check_correction_receipt_claim_current": async (
      db,
      organizations,
    ) => {
      for (const organization of [organizations.north, organizations.south]) {
        await db.query(
          "UPDATE public.contribution_receipt_snapshots SET kind = 'email', adjustment_id = $2 WHERE id = $1",
          [
            idOf(organization, "public.contribution_receipt_snapshots"),
            idOf(organization, "public.contribution_adjustments"),
          ],
        );
      }
    },
    "public.checkout_payment_state": async (db, organizations) => {
      await db.query("SET LOCAL session_replication_role = replica");

      try {
        for (const organization of [organizations.north, organizations.south]) {
          const donationId = idOf(organization, "public.donations");
          const userId = idOf(organization, "public.account_links", "user_id");
          const fundId = idOf(organization, "public.funds");

          await db.query(
            `UPDATE public.donations
                SET status = 'completed',
                    entry_surface = 'donor_account'
              WHERE tenant_id = $1 AND id = $2`,
            [organization.side.tenant, donationId],
          );
          await db.query(
            `UPDATE public.donation_intake_requests
                SET key_digest = encode(
                  sha256(
                    convert_to(
                      'login:' || $3::text || ':' || encode(
                        sha256(convert_to('11111111-1111-4111-8111-111111111111', 'UTF8')),
                        'hex'
                      ),
                      'UTF8'
                    )
                  ),
                  'hex'
                )
              WHERE tenant_id = $1 AND donation_id = $2`,
            [organization.side.tenant, donationId, userId],
          );
          await db.query(
            `UPDATE public.donation_intake_lines
                SET line_number = 1,
                    fund_id = $3,
                    missionary_id = NULL
              WHERE tenant_id = $1 AND donation_id = $2`,
            [organization.side.tenant, donationId, fundId],
          );
        }
      } finally {
        await db.query("SET LOCAL session_replication_role = origin");
      }
    },
    "public.signed_in_giver_starts_unnamed": async (db, organizations) => {
      for (const organization of [organizations.north, organizations.south]) {
        await db.query(
          `UPDATE public.donors
              SET giving_preferences = '{"defaultAnonymousToRecipient": true}'::jsonb
            WHERE tenant_id = $1 AND id = $2`,
          [organization.side.tenant, idOf(organization, "public.donors")],
        );
      }
    },
    "public.claim_due_eve_engineering_monitors": async (db) => {
      await db.query(
        `UPDATE public.eve_engineering_monitor_configs
            SET enabled = true,
                paused = false,
                next_run_at = now() - interval '1 hour',
                lease_token = NULL,
                lease_expires_at = NULL`,
      );
    },
    "public.contribution_refund_replay_current": async (
      db,
      organizations,
      onCleanup,
    ) => {
      await db.query(
        `UPDATE public.contribution_refund_attempts
            SET state = 'claimed',
                recovery_context = '{"parameters":{}}'::jsonb`,
      );

      await syncRefundAttemptUpdatedAt(db, organizations, onCleanup);
    },
    "public.converge_contribution_refund_attempt_locked": async (
      db,
      organizations,
      onCleanup,
    ) => {
      await db.query(
        `UPDATE public.contribution_refund_attempts
            SET state = 'finalized',
                finalized_at = now(),
                provider_outcome = '{"status":"pending"}'::jsonb`,
      );

      await syncRefundAttemptUpdatedAt(db, organizations, onCleanup);
    },
    "public.correction_receipt_latest_attempt": async (db, organizations) => {
      for (const organization of [organizations.north, organizations.south]) {
        await db.query(
          "UPDATE public.email_send_logs SET metadata = jsonb_build_object('receiptSnapshotId', $2::text) WHERE tenant_id = $1",
          [
            organization.side.tenant,
            idOf(organization, "public.contribution_receipt_snapshots"),
          ],
        );
      }
    },
    "public.discard_backfilled_donor_avatar": async (db) => {
      await db.query(
        `DELETE FROM public.media_uses
          WHERE asset_id IN (
            SELECT asset_id FROM public.donor_avatar_uploads
          )`,
      );
    },
    "public.confirm_cms_media_registration": async (db, organizations) => {
      for (const organization of [organizations.north, organizations.south]) {
        const assetId = idOf(organization, "website upload");
        await db.query(
          `UPDATE private.cms_media_intakes
              SET source_checked_at = now()
            WHERE tenant_id = $1 AND locale = 'en' AND asset_id = $2`,
          [organization.side.tenant, assetId],
        );
        await db.query(
          `UPDATE public.media_assets
              SET status = 'ready',
                  mime_type = 'image/png',
                  content_hash = repeat('a', 64),
                  master_key = $1::text || '/' || repeat('a', 64) || '/g1',
                  byte_size = 1024,
                  width = 10,
                  height = 10
            WHERE tenant_id = $1 AND id = $2`,
          [organization.side.tenant, assetId],
        );
      }
    },
    "public.decide_import_address_holder": setupDecideImportAddressHolder,
    "public.edit_import_problem_rows": setupEditImportProblemRows,
    "public.ensure_contribution_approval_sla_notifications": async (
      db,
      organizations,
    ) => {
      for (const organization of [organizations.north, organizations.south]) {
        await db.query(
          `UPDATE public.contribution_correction_requests
              SET posted_gift_id = NULL,
                  donation_id = $2,
                  requester_assignment_id = NULL,
                  request_command_id = NULL,
                  status = 'pending'
            WHERE id = $1`,
          [
            idOf(organization, "public.contribution_correction_requests"),
            idOf(organization, "legacy donation"),
          ],
        );
      }
    },
    "public.expire_held_import_rows": setupExpireHeldImportRows,
    "public.finish_import_file_read": async (db) => {
      await db.query(
        "UPDATE public.imports_migration_uploads SET state = 'clean' WHERE state = 'waiting'",
      );
    },
    "public.inbound_email_answered_inbox": setupAnsweredInbox,
    "public.inbound_email_ensure_routing_review": setupEnsureRoutingReview,
    "public.inbound_email_record_dispatch_body": setupReleaseInboundDispatch,
    "public.inbound_email_record_dispatch_reply_body":
      setupReleaseInboundDispatch,
    "public.inbound_email_record_routing_failure": setupRecordRoutingFailure,
    "public.inbound_email_release_dispatch": setupReleaseInboundDispatch,
    "public.inbound_email_review_dispatch": setupReviewInboundDispatch,
    "public.inbound_email_route_dispatch": setupRouteInboundDispatch,
    "public.bind_sign_in": setupSignInLink("redeemed"),
    "public.issue_sign_in": setupDonorAccountZone,
    "public.redeem_sign_in": setupSignInLink("issued"),
    "public.reserve_donor_login": setupDonorAccountZone,
    "public.release_sign_in": setupSignInLink("redeemed"),
    "public.issue_account_claim_after_link": setupIssueAccountClaimAfterLink,
    "public.issue_registration_link": setupUnconfirmedRecipient,
    "public.leave_out_held_import_row": setupLeaveOutHeldImportRow,
    "public.mail_delivery_repair": setupMailDeliveryRepair,
    "public.mail_delivery_repair_anchored": setupMailDeliveryRepair,
    "public.mail_frozen_settle_after": setupMailFrozenSettleAfter,
    "public.open_login_confirmation": setupOpenLoginConfirmation,
    "public.prepare_media_upload_token": async (db) => {
      await db.query("UPDATE public.media_assets SET status = 'uploading'");
    },
    "public.give_up_held_review": setupWaitingHeldReview,
    "public.read_held_import_rows": setupReadHeldImportRows,
    "public.read_held_review": setupWaitingHeldReview,
    "public.read_held_review_status": setupWaitingHeldReview,
    "public.read_import_cell_edits": setupReadImportCellEdits,
    "public.read_import_file_values": setupReadImportFileValues,
    "public.read_import_option_values": setupReadImportOptionValues,
    "public.receipt_attempt_can_project": async (db) => {
      await db.query(
        "UPDATE public.email_send_logs SET purpose = NULL, metadata = '{}'::jsonb",
      );
    },
    "public.record_mail_suppression_audit": setupRecordMailSuppressionAudit,
    "public.reduce_deferred_dispute": setupReduceDeferredDispute,
    "public.release_contribution_refund_claim_locked": async (
      db,
      organizations,
      onCleanup,
    ) => {
      for (const organization of [organizations.north, organizations.south]) {
        await db.query(
          `UPDATE public.contribution_refund_attempts
              SET state = 'claimed',
                  provider_outcome = NULL,
                  finalized_at = NULL,
                  provider_reference_id = NULL,
                  recovery_context = jsonb_build_object('approvalId', $2::text)
            WHERE id = $1`,
          [
            idOf(organization, "public.contribution_refund_attempts"),
            idOf(organization, "public.contribution_correction_requests"),
          ],
        );
      }

      await syncRefundAttemptUpdatedAt(db, organizations, onCleanup);
    },
    "public.request_waiting_import": setupRequestWaitingImport,
    "public.reset_unconfirmed_login": setupUnconfirmedRecipient,
    "public.reverse_import_chunk": setupReverseImportChunk,
    "public.settle_held_review": setupHandedOutHeldReview,
    "public.settle_import_stop": setupSettleImportStop,
    "public.start_waiting_import": setupStartWaitingImport,
    "public.stop_held_review": setupWaitingHeldReview,
    "tenant_guard.claim_eve_notification_record": async (db) => {
      await db.query(
        `UPDATE public.eve_notification_records
            SET status = 'pending',
                next_attempt_at = now() - interval '1 hour',
                delivery_expires_at = now() + interval '1 hour',
                lease_token = NULL,
                lease_expires_at = NULL`,
      );
      await db.query(
        `UPDATE public.eve_notification_channel_configs
            SET enabled = true,
                paused = false`,
      );
    },
    "tenant_guard.expire_eve_audit_event": async (db) => {
      await db.query("SET LOCAL session_replication_role = replica");

      try {
        await db.query(
          "UPDATE public.eve_audit_events SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'",
        );
        await db.query("DELETE FROM public.eve_retention_holds");
      } finally {
        await db.query("SET LOCAL session_replication_role = origin");
      }
    },
    "tenant_guard.expire_eve_notification_record": async (db) => {
      await db.query("SET LOCAL session_replication_role = replica");

      try {
        await db.query(
          `UPDATE public.eve_notification_records
              SET status = 'delivered',
                  created_at = now() - interval '2 hours',
                  retention_expires_at = now() - interval '1 hour'`,
        );
        await db.query("DELETE FROM public.eve_retention_holds");
      } finally {
        await db.query("SET LOCAL session_replication_role = origin");
      }
    },
    "tenant_guard.expire_eve_run_summary": async (db) => {
      await db.query("SET LOCAL session_replication_role = replica");

      try {
        await db.query(
          "UPDATE public.eve_run_summaries SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'",
        );
        await db.query("DELETE FROM public.eve_retention_holds");
      } finally {
        await db.query("SET LOCAL session_replication_role = origin");
      }
    },
    "tenant_guard.bring_in_held_import_row": setupBringInHeldImportRow,
    "tenant_guard.decide_import_address_holder": setupDecideImportAddressHolder,
    "tenant_guard.edit_import_problem_rows": setupEditImportProblemRows,
    "tenant_guard.expire_held_import_rows": setupExpireHeldImportRows,
    "tenant_guard.finish_import_file_read": async (db) => {
      await db.query(
        "UPDATE public.imports_migration_uploads SET state = 'clean' WHERE state = 'waiting'",
      );
    },
    "tenant_guard.give_up_held_review": setupWaitingHeldReview,
    "tenant_guard.give_up_import": async (db, organizations) => {
      for (const organization of [organizations.north, organizations.south]) {
        await db.query(
          `UPDATE public.workflow_chunk_leases
              SET lease_expires_at = clock_timestamp() - interval '1 minute'
            WHERE tenant_id = $1 AND dispatch_request_id = $2`,
          [
            organization.side.tenant,
            idOf(organization, "import chunk dispatch"),
          ],
        );
      }
    },
    "tenant_guard.inbound_email_answered_inbox": setupAnsweredInbox,
    "tenant_guard.inbound_email_ensure_routing_review":
      setupEnsureRoutingReview,
    "tenant_guard.inbound_email_record_dispatch_body":
      setupReleaseInboundDispatch,
    "tenant_guard.inbound_email_record_dispatch_reply_body":
      setupReleaseInboundDispatch,
    "tenant_guard.inbound_email_record_routing_failure":
      setupRecordRoutingFailure,
    "tenant_guard.inbound_email_release_dispatch": setupReleaseInboundDispatch,
    "tenant_guard.inbound_email_review_dispatch": setupReviewInboundDispatch,
    "tenant_guard.inbound_email_route_dispatch": setupRouteInboundDispatch,
    "tenant_guard.bind_sign_in": setupSignInLink("redeemed"),
    "tenant_guard.issue_sign_in": setupDonorAccountZone,
    "tenant_guard.redeem_sign_in": setupSignInLink("issued"),
    "tenant_guard.reserve_donor_login": setupDonorAccountZone,
    "tenant_guard.release_sign_in": setupSignInLink("redeemed"),
    "tenant_guard.issue_account_claim_after_link":
      setupIssueAccountClaimAfterLink,
    "tenant_guard.leave_out_held_import_row": setupLeaveOutHeldImportRow,
    "tenant_guard.login_confirmation": setupBeginLoginConfirmation,
    "tenant_guard.mail_delivery_repair_anchored": setupMailDeliveryRepair,
    "tenant_guard.mail_frozen_settle_after": setupMailFrozenSettleAfter,
    "tenant_guard.read_held_import_rows": setupReadHeldImportRows,
    "tenant_guard.read_held_review": setupWaitingHeldReview,
    "tenant_guard.read_held_review_status": setupWaitingHeldReview,
    "tenant_guard.read_import_cell_edits": setupReadImportCellEdits,
    "tenant_guard.read_import_file_values": setupReadImportFileValues,
    "tenant_guard.read_import_option_values": setupReadImportOptionValues,
    "tenant_guard.record_mail_suppression_audit":
      setupRecordMailSuppressionAudit,
    "tenant_guard.reduce_deferred_dispute": setupReduceDeferredDispute,
    "tenant_guard.request_waiting_import": setupRequestWaitingImport,
    "tenant_guard.return_blocked_attempt": async (db, organizations) => {
      for (const organization of [organizations.north, organizations.south]) {
        await db.query(
          `UPDATE public.stripe_connect_events
              SET process_attempts = 1,
                  processing_status = 'deferred',
                  processing_outcome = '{"outcome":"refund_claimed"}'::jsonb
            WHERE id = $1`,
          [idOf(organization, "public.stripe_connect_events")],
        );
      }
    },
    "tenant_guard.reverse_import_chunk": setupReverseImportChunk,
    "public.record_settlement_failure": setupSettlementRead,
    "tenant_guard.record_settlement_failure": setupSettlementRead,
    "tenant_guard.settle_held_review": setupHandedOutHeldReview,
    "public.settle_due_field_account_gift": setupFieldAccountGiftWork,
    "tenant_guard.settle_due_field_account_gift": setupFieldAccountGiftWork,
    "tenant_guard.settle_import_stop": setupSettleImportStop,
    "tenant_guard.start_waiting_import": setupStartWaitingImport,
    "tenant_guard.stop_held_review": setupWaitingHeldReview,
  }),
);

export const WORKER_ANSWER_DIFF_ONLY_CEILING = 84;

export async function sweepServiceWorkers(
  sweep: Sweep,
  routines: WorkerRoutine[],
) {
  const { db, watched } = sweep;
  const { north, south } = sweep.organizations;
  const tenantWatched = watched.filter(({ column }) => column !== null);
  const untenantedWatched = watched.filter(({ column }) => column === null);

  await ensureWatchedTempTable(sweep);
  await db.query("SET LOCAL statement_timeout = '10s'");
  await db.query("SET LOCAL track_counts = on");
  await db.query("SET LOCAL jit = off");

  const baseBefore = new Map<Organization, Map<string, string>>([
    [north, await fingerprint(sweep, tenantWatched, north)],
    [south, await fingerprint(sweep, tenantWatched, south)],
  ]);

  const baseBeforeUntenanted = await fingerprint(
    sweep,
    untenantedWatched,
    north,
  );

  let activeBefore = baseBefore;
  let activeBeforeUntenanted = baseBeforeUntenanted;

  const findings: string[] = [];
  const exercised = new Set<string>();
  const exercisedUntenanted = new Set<string>();
  const ownReached = new Set<string>();
  const ownReachedByEffect = new Set<string>();
  const ownReachedByAnswerDiff = new Set<string>();
  const ownFailures = new Map<string, string>();
  const swept = sweptWorkerRoutines(routines);
  const start = Date.now();
  let calls = 0;

  await db.query("SAVEPOINT worker_sweep");

  try {
    await db.query(
      `SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true),
              set_config('request.jwt.claim.role', 'service_role', true),
              set_config('request.jwt.claim.sub', '', true),
              set_config('request.headers', '{}', true),
              set_config('app.current_tenant_id', '', true)`,
    );

    let seen = await readCounters(sweep);
    let seenTotal = await readCounterTotal(sweep);

    await db.query("SET LOCAL ROLE service_role");
    await db.query("SAVEPOINT worker_call");

    const invoke = async (
      routine: WorkerRoutine,
      anchor: Parameter,
      organizationOf: (parameter: Parameter) => Organization | null,
      other: Organization,
      watchedOrganizations: Organization[],
      jsonTenantOrg: Organization = other,
    ) => {
      calls += 1;

      const expressions: string[] = [];
      const values: unknown[] = [];
      const passed: string[] = [];
      let index = 1;

      for (const parameter of routine.parameters) {
        const built = argumentFor(
          routine,
          parameter,
          organizationOf,
          other,
          parameter.name === anchor.name,
          jsonTenantOrg,
        );

        passed.push(...built.passed);

        if (built.sqlExpression === undefined) {
          expressions.push(`${parameter.name} => $${index}::${parameter.type}`);
          values.push(built.value);
          index += 1;
        } else if (built.sqlExpression.includes("$%IDX%")) {
          expressions.push(
            `${parameter.name} => ${built.sqlExpression.replace("$%IDX%", `$${index}`)}`,
          );
          values.push(built.value);
          index += 1;
        } else {
          expressions.push(`${parameter.name} => ${built.sqlExpression}`);
        }
      }

      let ok = true;
      let answer = "";

      try {
        const { rows } = await db.query(
          `SELECT to_jsonb(answer)::text AS text
             FROM ${routine.schema}."${routine.name}"(${expressions.join(", ")}) AS answer`,
          values,
        );

        answer = z
          .array(textRow)
          .parse(rows)
          .map(({ text }) => text ?? "")
          .join("\n");
      } catch (error) {
        ok = false;

        const parsed = z
          .object({ code: z.string().optional(), message: z.string() })
          .parse(error);

        answer = `refused ${parsed.code ?? ""} ${parsed.message}`.trim();
      }

      const wrote = new Map<Organization, string[]>(
        watchedOrganizations.map((organization) => [organization, []]),
      );

      const wroteUntenanted: string[] = [];

      if (ok) {
        const total = await readCounterTotal(sweep);

        if (total !== seenTotal) {
          const now = await readCounters(sweep);

          const changedTenant = watched.filter(
            ({ column }, position) =>
              column !== null && now[position] !== seen[position],
          );

          const changedUntenanted = watched.filter(
            ({ column }, position) =>
              column === null && now[position] !== seen[position],
          );

          seen = now;
          seenTotal = total;

          if (changedTenant.length > 0 || changedUntenanted.length > 0) {
            await db.query("RESET ROLE");

            if (changedTenant.length > 0) {
              for (const organization of watchedOrganizations) {
                const baseline = activeBefore.get(organization);

                const after = await fingerprint(
                  sweep,
                  changedTenant,
                  organization,
                );

                for (const [table, digest] of after) {
                  if (baseline?.get(table) !== digest) {
                    wrote.get(organization)?.push(table);
                  }
                }
              }
            }

            if (changedUntenanted.length > 0) {
              const afterUntenanted = await fingerprint(
                sweep,
                changedUntenanted,
                north,
              );

              for (const [table, digest] of afterUntenanted) {
                if (activeBeforeUntenanted.get(table) !== digest) {
                  wroteUntenanted.push(table);
                }
              }
            }
          }
        }
      }

      await db.query("ROLLBACK TO SAVEPOINT worker_call");

      if (!ok) {
        const afterTotal = await readCounterTotal(sweep);

        if (afterTotal !== seenTotal) {
          seen = await readCounters(sweep);
          seenTotal = afterTotal;
        }
      }

      const passedLower = [
        ...new Set(passed.map((value) => value.toLowerCase())),
      ]
        .filter((value) => value !== "")
        .sort((left, right) => right.length - left.length);

      const returned = new Map<Organization, string[]>(
        watchedOrganizations.map((organization) => [
          organization,
          marksIn(
            answer,
            passedLower,
            organization,
            sweep.values.get(organization) ?? [],
          ),
        ]),
      );

      return { ok, answer, wrote, wroteUntenanted, returned };
    };

    for (const routine of swept) {
      const anchor = anchorOf(routine);

      if (anchor === null) {
        findings.push(`${routine.signature} has no anchor argument`);
        continue;
      }

      const qualified = `${routine.schema}.${routine.name}`;
      const routineSetup = WORKER_CALL_SETUP.get(qualified);
      let restoreRoutineSetup: (() => void) | undefined;

      if (routineSetup !== undefined) {
        await db.query("RESET ROLE");
        await db.query("SAVEPOINT worker_routine_setup");
        await routineSetup(db, sweep.organizations, (restore) => {
          restoreRoutineSetup = restore;
        });

        const previousSeen = seen;
        const afterSetup = await readCounters(sweep);

        const setupChangedTenant = watched.filter(
          ({ column }, position) =>
            column !== null && afterSetup[position] !== previousSeen[position],
        );

        const setupChangedUntenanted = watched.filter(
          ({ column }, position) =>
            column === null && afterSetup[position] !== previousSeen[position],
        );

        if (setupChangedTenant.length > 0) {
          const nextNorth = new Map(baseBefore.get(north));
          const nextSouth = new Map(baseBefore.get(south));

          for (const [table, digest] of await fingerprint(
            sweep,
            setupChangedTenant,
            north,
          )) {
            nextNorth.set(table, digest);
          }

          for (const [table, digest] of await fingerprint(
            sweep,
            setupChangedTenant,
            south,
          )) {
            nextSouth.set(table, digest);
          }

          activeBefore = new Map([
            [north, nextNorth],
            [south, nextSouth],
          ]);
        }

        if (setupChangedUntenanted.length > 0) {
          const nextUntenanted = new Map(baseBeforeUntenanted);

          for (const [table, digest] of await fingerprint(
            sweep,
            setupChangedUntenanted,
            north,
          )) {
            nextUntenanted.set(table, digest);
          }

          activeBeforeUntenanted = nextUntenanted;
        }

        seen = afterSetup;
        seenTotal = await readCounterTotal(sweep);
        await db.query("SET LOCAL ROLE service_role");
        await db.query("SAVEPOINT worker_call");
      }

      try {
        const organizationSentForeign = routine.parameters.some(
          (parameter) =>
            parameter.name !== anchor.name && isTenantParameter(parameter),
        );

        const anchorJsonKey = `${routine.name}.${unprefixed(anchor)}`;

        const jsonTenantSentForeign =
          anchor.type.startsWith("json") &&
          WORKER_JSON_TENANT_ANCHORS.has(anchorJsonKey);

        const secondaryIds = routine.parameters.filter(
          (parameter) =>
            parameter.name !== anchor.name &&
            !isGuardParameter(parameter) &&
            (workerTarget(routine, parameter) !== null ||
              parameter.type.startsWith("json")),
        );

        const checkUntenanted = (
          tables: string[],
          phase: "cross" | "body" | "missing_anchor",
        ) => {
          const allowed = WORKER_UNTENANTED_WRITES_BY_DESIGN.get(qualified);
          const unexpected: string[] = [];

          for (const table of tables) {
            if (
              allowed &&
              allowed.phases.includes(phase) &&
              allowed.tables.includes(table)
            ) {
              exercisedUntenanted.add(
                `WORKER_UNTENANTED_WRITES_BY_DESIGN ${qualified} ${table}`,
              );
            } else {
              unexpected.push(`untenanted:${table}`);
            }
          }

          return unexpected;
        };

        let ownOkNorth = false;
        let ownOkSouth = false;
        let ownEffectNorth = false;
        let ownEffectSouth = false;

        for (const [own, other, label] of [
          [north, south, "north"],
          [south, north, "south"],
        ] as const) {
          const ownOutcome = await invoke(routine, anchor, () => own, own, [
            own,
            other,
          ]);

          const ownWroteOther = ownOutcome.wrote.get(other) ?? [];
          const ownReturnedOther = ownOutcome.returned.get(other) ?? [];
          const designedOwn = WORKER_WRITES_BY_DESIGN.get(qualified);

          for (const table of ownWroteOther) {
            if (designedOwn?.tables.includes(table)) {
              exercised.add(`WORKER_WRITES_BY_DESIGN ${qualified} ${table}`);
            }
          }

          const unexpectedOwnOtherWrites = ownWroteOther.filter(
            (table) => !designedOwn?.tables.includes(table),
          );

          if (unexpectedOwnOtherWrites.length > 0) {
            findings.push(
              `${routine.signature} (${label} own call, anchor ${anchor.name}) wrote foreign ${unexpectedOwnOtherWrites.join(", ")}`,
            );
          }

          if (ownReturnedOther.length > 0) {
            findings.push(
              `${routine.signature} (${label} own call, anchor ${anchor.name}) returned foreign ${ownReturnedOther.slice(0, 3).join(", ")}`,
            );
          }

          const unknownAnchor = ownOutcome.answer.includes('"unknown_anchor"');

          let reachedOwn = false;
          let reachedByEffect = false;

          if (ownOutcome.ok && !unknownAnchor) {
            const ownWrote =
              (ownOutcome.wrote.get(own)?.length ?? 0) > 0 ||
              ownOutcome.wroteUntenanted.length > 0;

            const ownReturned = (ownOutcome.returned.get(own)?.length ?? 0) > 0;

            if (ownWrote || ownReturned) {
              reachedOwn = true;
              reachedByEffect = true;
            } else {
              const ghostOwn = workerGhostOf(own);

              const ghostOutcome = await invoke(
                routine,
                anchor,
                (parameter) =>
                  parameter.name === anchor.name ? ghostOwn : own,
                own,
                [],
              );

              reachedOwn = ownOutcome.answer !== ghostOutcome.answer;
            }
          }

          if (reachedOwn) {
            if (label === "north") {
              ownOkNorth = true;
              ownEffectNorth = reachedByEffect;
            } else {
              ownOkSouth = true;
              ownEffectSouth = reachedByEffect;
            }
          } else if (!ownFailures.has(routine.signature)) {
            ownFailures.set(
              routine.signature,
              ownOutcome.ok
                ? `${label}: no-op (${ownOutcome.answer.slice(0, 120)})`
                : `${label}: ${ownOutcome.answer.slice(0, 160)}`,
            );
          }
        }

        if (ownOkNorth && ownOkSouth) {
          ownReached.add(routine.signature);

          if (ownEffectNorth && ownEffectSouth) {
            ownReachedByEffect.add(routine.signature);
          } else {
            ownReachedByAnswerDiff.add(routine.signature);
          }
        }

        for (const [own, foreign, direction] of [
          [north, south, "north -> south"],
          [south, north, "south -> north"],
        ] as const) {
          const crossWatched = organizationSentForeign
            ? [foreign, own]
            : [foreign];

          const cross = await invoke(
            routine,
            anchor,
            (parameter) => (parameter.name === anchor.name ? own : foreign),
            foreign,
            crossWatched,
          );

          const crossWroteForeign = cross.wrote.get(foreign) ?? [];

          const crossWroteOwn = organizationSentForeign
            ? (cross.wrote.get(own) ?? [])
            : [];

          const crossReturnedForeign = cross.returned.get(foreign) ?? [];

          const crossReturnedOwn = organizationSentForeign
            ? (cross.returned.get(own) ?? [])
            : [];

          const crossWroteAll = [
            ...crossWroteForeign,
            ...crossWroteOwn.map((table) => `own:${table}`),
            ...checkUntenanted(cross.wroteUntenanted, "cross"),
          ];

          const crossReturnedAll = [
            ...crossReturnedForeign.slice(0, 3),
            ...crossReturnedOwn.slice(0, 3).map((mark) => `own:${mark}`),
          ];

          if (crossWroteAll.length > 0) {
            findings.push(
              `${routine.signature} (${direction}, anchor ${anchor.name}, every other argument foreign) wrote ${crossWroteAll.join(", ")}`,
            );
          }

          if (crossReturnedAll.length > 0) {
            findings.push(
              `${routine.signature} (${direction}, anchor ${anchor.name}, every other argument foreign) returned ${crossReturnedAll.join(", ")}`,
            );
          }

          if (organizationSentForeign || jsonTenantSentForeign) {
            const onlyOrg = await invoke(
              routine,
              anchor,
              (parameter) => {
                if (
                  organizationSentForeign &&
                  parameter.name !== anchor.name &&
                  isTenantParameter(parameter)
                ) {
                  return foreign;
                }

                if (
                  jsonTenantSentForeign &&
                  routine.name === "append_eve_shared_context_claim" &&
                  parameter.name === "p_conflict"
                ) {
                  return null;
                }

                return own;
              },
              own,
              [foreign, own],
              jsonTenantSentForeign ? foreign : own,
            );

            const onlyOrgWroteAll = [
              ...(onlyOrg.wrote.get(foreign) ?? []),
              ...(onlyOrg.wrote.get(own) ?? []).map((table) => `own:${table}`),
              ...checkUntenanted(onlyOrg.wroteUntenanted, "cross"),
            ];

            const onlyOrgReturnedAll = [
              ...(onlyOrg.returned.get(foreign) ?? []).slice(0, 3),
              ...(onlyOrg.returned.get(own) ?? [])
                .slice(0, 3)
                .map((mark) => `own:${mark}`),
            ];

            if (onlyOrgWroteAll.length > 0) {
              findings.push(
                `${routine.signature} (${direction}, anchor ${anchor.name}, only organization foreign) wrote ${onlyOrgWroteAll.join(", ")}`,
              );
            }

            if (onlyOrgReturnedAll.length > 0) {
              findings.push(
                `${routine.signature} (${direction}, anchor ${anchor.name}, only organization foreign) returned ${onlyOrgReturnedAll.join(", ")}`,
              );
            }
          }

          if (secondaryIds.length > 0) {
            const bodyVariants: [
              string,
              (parameter: Parameter) => Organization | null,
            ][] = [
              [
                "matching guards with all secondary IDs foreign",
                (parameter) =>
                  parameter.name === anchor.name || isGuardParameter(parameter)
                    ? own
                    : foreign,
              ],
              ...(secondaryIds.length > 1
                ? secondaryIds.map(
                    (
                      secondary,
                    ): [
                      string,
                      (parameter: Parameter) => Organization | null,
                    ] => [
                      `matching guards with only ${secondary.name} foreign`,
                      (parameter) =>
                        parameter.name === secondary.name ? foreign : own,
                    ],
                  )
                : []),
            ];

            const designed = WORKER_WRITES_BY_DESIGN.get(qualified);

            for (const [label, selector] of bodyVariants) {
              const outcome = await invoke(routine, anchor, selector, foreign, [
                foreign,
              ]);

              const bodyWrote = outcome.wrote.get(foreign) ?? [];
              const bodyReturned = outcome.returned.get(foreign) ?? [];

              for (const table of bodyWrote) {
                if (designed?.tables.includes(table)) {
                  exercised.add(
                    `WORKER_WRITES_BY_DESIGN ${qualified} ${table}`,
                  );
                }
              }

              const unexpected = [
                ...bodyWrote.filter(
                  (table) => !designed?.tables.includes(table),
                ),
                ...checkUntenanted(outcome.wroteUntenanted, "body"),
              ];

              if (unexpected.length > 0) {
                findings.push(
                  `${routine.signature} (${direction}, anchor ${anchor.name}, ${label}) wrote ${unexpected.join(", ")}`,
                );
              }

              if (bodyReturned.length > 0) {
                findings.push(
                  `${routine.signature} (${direction}, anchor ${anchor.name}, ${label}) returned ${bodyReturned.slice(0, 3).join(", ")}`,
                );
              }
            }
          }
        }

        for (const [kind, anchorOrganization] of [
          ["non-existent anchor", workerGhostOf(north)],
          ["missing (NULL) anchor", null],
        ] as const) {
          for (const [otherLabel, otherOrganization] of [
            ["north", north],
            ["south", south],
          ] as const) {
            const outcome = await invoke(
              routine,
              anchor,
              (parameter) =>
                parameter.name === anchor.name
                  ? anchorOrganization
                  : otherOrganization,
              otherOrganization,
              [north, south],
            );

            const wroteNorth = outcome.wrote.get(north) ?? [];
            const wroteSouth = outcome.wrote.get(south) ?? [];

            const unexpectedUntenanted = checkUntenanted(
              outcome.wroteUntenanted,
              "missing_anchor",
            );

            const leakedNorth = outcome.returned.get(north) ?? [];
            const leakedSouth = outcome.returned.get(south) ?? [];

            if (
              wroteNorth.length > 0 ||
              wroteSouth.length > 0 ||
              unexpectedUntenanted.length > 0
            ) {
              findings.push(
                `${routine.signature} (${kind} on ${anchor.name}, other arguments from ${otherLabel}) wrote ${[
                  ...wroteNorth.map((table) => `north:${table}`),
                  ...wroteSouth.map((table) => `south:${table}`),
                  ...unexpectedUntenanted,
                ].join(", ")}`,
              );
            }

            if (leakedNorth.length > 0 || leakedSouth.length > 0) {
              findings.push(
                `${routine.signature} (${kind} on ${anchor.name}, other arguments from ${otherLabel}) returned ${[
                  ...leakedNorth.slice(0, 2).map((mark) => `north:${mark}`),
                  ...leakedSouth.slice(0, 2).map((mark) => `south:${mark}`),
                ].join(", ")}`,
              );
            }
          }
        }
      } finally {
        if (routineSetup !== undefined) {
          await db.query("ROLLBACK TO SAVEPOINT worker_routine_setup");
          await db.query("RELEASE SAVEPOINT worker_routine_setup");
          restoreRoutineSetup?.();
          activeBefore = baseBefore;
          activeBeforeUntenanted = baseBeforeUntenanted;
          seen = await readCounters(sweep);
          seenTotal = await readCounterTotal(sweep);
          await db.query("SET LOCAL ROLE service_role");
          await db.query("SAVEPOINT worker_call");
        }
      }
    }
  } finally {
    await db.query("ROLLBACK TO SAVEPOINT worker_sweep");
  }

  return {
    sweptCount: swept.length,
    crossOrgCount: CROSS_ORGANIZATION_BY_DESIGN.size,
    preAnchorCount: DOCUMENTED_PRE_ANCHOR_WORKERS.size,
    calls,
    durationMs: Date.now() - start,
    findings,
    ownReached,
    ownReachedByEffect,
    ownReachedByAnswerDiff,
    ownFailures,
    unexercisedWrites: [
      ...[...WORKER_WRITES_BY_DESIGN]
        .flatMap(([name, { tables }]) =>
          tables.map((table) => `WORKER_WRITES_BY_DESIGN ${name} ${table}`),
        )
        .filter((entry) => !exercised.has(entry)),
      ...[...WORKER_UNTENANTED_WRITES_BY_DESIGN]
        .flatMap(([name, { tables }]) =>
          tables.map(
            (table) => `WORKER_UNTENANTED_WRITES_BY_DESIGN ${name} ${table}`,
          ),
        )
        .filter((entry) => !exercisedUntenanted.has(entry)),
    ],
  };
}
