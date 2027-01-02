// Tenant RLS catalog gate (#2253, extended by AL-2674). Every public tenant
// table (relkind r/p with a live tenant_id) must have RLS enabled and forced,
// and either at least one policy or a reviewed entry in the #2251
// deny-by-default list. Owners of tenant tables and of SECURITY DEFINER
// functions in the app schemas must bypass RLS (#2251 owner invariant), except
// the command role tenant_guard inside its own schema; tenant_guard owns
// nothing outside it, and postgres owns every definer in `platform`. Every
// SECURITY DEFINER function in the app schemas has a fixed search path (empty
// in the command schemas, never naming "$user" elsewhere) and no PUBLIC
// EXECUTE; anon may execute one only from the reviewed allowlist of public
// reads (plan 5.4), and authenticated one outside the command schemas only
// from that list or AUTHENTICATED_DEFINERS. In the command schemas, a function
// signed-in users can execute is a human entry point (tenant_guard) whose
// first statement is the human preamble, or a platform command (platform)
// whose DECLARE section runs the operator check; no function there is
// executable by both signed-in users and the service key, or by PUBLIC or
// anon. A function elsewhere that calls into a command schema is a SECURITY
// INVOKER wrapper with a fixed search path, closed to PUBLIC and anon, and
// open to signed-in users only when it calls human entry points or platform
// commands; no function outside the command schemas has one on its search
// path, and none in them names the auth schema (SQL-standard bodies included).
// In `public`, PUBLIC holds no table or column grant, anon, authenticated and
// service_role none of TRUNCATE, REFERENCES, TRIGGER or MAINTAIN, and nothing
// anon or authenticated holds, itself or through a role it uses or can SET ROLE
// to, is on a view or lacks a policy reaching it (20261117034926, widened to
// views and columns); service_role holds CREATE on no schema of the chain
// (issue 2841). Run by supabase-migrations.mjs; #516 reuses it. See tenant-guard.md.
import { CMS_CATALOG_SQL, evaluateCmsCatalog } from "../lib/catalog-cms.mjs";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  COMMAND_PREAMBLES,
  DEFINER_CALLER_CHECK_EXCEPTIONS_PATH,
  callsApprovedCallerHelper as callsApprovedCallerHelperWithStrip,
  closingParenthesis,
  countJudgedStoragePolicies,
  definerCallerCheckCounts as countDefinerCallerChecks,
  evaluateDefinerCallerChecks as evaluateDefinerCallerChecksWithStrip,
  evaluateStoragePolicies as evaluateStoragePoliciesWithHelpers,
  storagePolicyExpressionScoped as storagePolicyExpressionScopedWithHelpers,
} from "../lib/catalog-definer-and-storage.mjs";
import { runPsqlQuery } from "../lib/psql.mjs";
import { EXCLUDED_SCHEMA_PATTERN } from "../release/schema-fingerprint.mjs";
import {
  isAssignmentReader,
  ownMinistryEntry,
  agentOpeningExceptions,
  eveOperatorOpeningExceptions,
  donorStopOpeningExceptions,
  ownMinistryExceptions,
  reviewedOwnMinistryHelpers,
  preMembershipExceptions,
  protectedEntry,
  WORKER_WRAPPER_ANCHOR_LOOKUPS,
  WORKER_WRAPPER_ANCHOR_SIGNATURES,
  workerWrapperCallsLookup,
  workerWrapperHasWrite,
  workerWrapperPassesTenantArg,
} from "./command-entry-boundaries.mjs";
import keyExceptions from "../../docs/security/tenant-key-exceptions.json" with { type: "json" };
import sameTenantKeyExceptions from "../../docs/security/same-tenant-key-exceptions.json" with { type: "json" };

const repoRoot = path.resolve(import.meta.dirname, "..", "..");

export const TENANT_RLS_EXCEPTIONS_PATH =
  "docs/security/rls-deny-by-default-exceptions.json";

export const SESSION_CLAIM_REVIEW_PATH =
  "docs/security/staff-session-claim-review.json";

const SESSION_READER = "private.staff_request_session_id()";
const CATALOG_GATE_PATH = "scripts/verify/tenant-rls-catalog.mjs";

/**
 * Reviewed signed-in policies of tenant tables that carry no request-tenant
 * condition, each pinned to its deparsed text (AL-2675, WP2b second release;
 * docs/security/tenant-policy-activation-review.md, section 3).
 */
export const TENANT_POLICY_EXCEPTIONS_PATH =
  "docs/security/tenant-policy-exceptions.json";

/** The helpers behind the request's tenant; none may read the token claim. */
export const TENANT_HELPERS = [
  "current_tenant_id",
  "request_tenant_id",
  "request_assignment_id",
  "request_assignment",
];

/** The tenant condition every signed-in policy of a tenant table carries, as deparsed. */
export const TENANT_CONDITION =
  "tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)";

export const STAFF_READ_HELPER = "authz.staff_read";

export const STAFF_NARROWED_READS = Object.freeze([
  "crm_notes|crm_notes_tenant_select",
  "crm_table_named_views|crm staff read",
  "crm_table_user_preferences|crm staff read",
  "member_care_activities|member care activities select",
  "member_care_goals|member care goals select",
  "member_care_private_notes|member care private notes select",
  "member_care_requirements|member care requirements select",
  "support_notification_preferences|support hub staff select",
  "support_saved_views|support hub staff select",
]);

export const OWN_ROW_READS = Object.freeze([
  "donor_feed_preferences|donor_feed_preferences_own_select",
  "missionaries|missionaries own row key read",
]);

export const KEPT_READS = Object.freeze([
  ...STAFF_NARROWED_READS,
  ...OWN_ROW_READS,
]);

export const LOCKED_READ_COLUMNS = Object.freeze([
  "donations.donor_id",
  "donations.pledge_id",
  "donations.provider_account_ref",
  "donations.stripe_charge_id",
  "donations.stripe_payment_intent_id",
  "donations.stripe_refund_ids",
  "donor_activities.donor_id",
  "donor_pledges.donor_id",
  "donor_pledges.payment_method",
  "donor_pledges.stripe_payment_method_id",
  "donor_pledges.stripe_subscription_id",
  "donors.stripe_customer_id",
  "email_send_logs.recipient_id",
  "email_send_logs.recipient_kind",
  "gift_receipt_facts.donor_address",
  "gift_receipt_facts.donor_id",
  "gift_receipt_facts.donor_legal_name",
  "gift_receipt_facts.fact_reason",
  "posted_gift_entries.entry_kind",
  "posted_gift_entries.entry_reason",
  "posted_gift_entries.source_key",
  "posted_gifts.donor_id",
]);

export const STAFF_ONLY_READS = Object.freeze([
  "donations",
  "donor_activities",
  "donor_pledges",
  "donors",
]);

/** Reviewed SECURITY DEFINER functions that anon may execute (plan 5.4). */
export const ANON_DEFINER_ALLOWLIST_PATH =
  "docs/security/anon-definer-allowlist.json";

export const DEFINER_SCHEMAS = [
  "public",
  "authz",
  "document_cutover",
  "private",
  "tenant_guard",
  "platform",
];

/** The non-bypass role that may own SECURITY DEFINER command functions, in its own schema only. */
export const COMMAND_OWNER = "tenant_guard";

/** The only owner of SECURITY DEFINER functions in `platform` (plan 7.2). */
export const PLATFORM_OWNER = "postgres";

/**
 * The command schemas and the call each lane's entry points make first: the
 * human-command preamble in tenant_guard, the shared operator check in
 * platform.
 */
export {
  APPROVED_CALLER_RESOLUTION_HELPERS,
  COMMAND_PREAMBLES,
  DEFINER_CALLER_CHECK_EXCEPTIONS_PATH,
} from "../lib/catalog-definer-and-storage.mjs";

const COMMAND_SCHEMAS = Object.keys(COMMAND_PREAMBLES);

export const AUTHENTICATED_DEFINERS = Object.freeze([
  "authz.approved_profile_photo_uses(p_asset_id uuid)",
  "authz.assignment_holds(p_capability text)",
  "authz.caller_donor_ids()",
  "authz.caller_is_verified_operator()",
  "authz.caller_member_care_tenant_ids()",
  "authz.caller_missionary_ids()",
  "authz.caller_partner_assignments()",
  "authz.caller_support_assignment_ids()",
  "authz.caller_tenant_ids()",
  "authz.crm_note_author_names()",
  "authz.crm_search_ids(p_tenant_id uuid, p_term text, p_limit integer, p_recent_ids uuid[])",
  "authz.has_membership(target_tenant uuid, required_roles authz.membership_role[])",
  "authz.has_staff_membership(target_tenant uuid, required_staff_roles authz.staff_role[])",
  "authz.media_asset_candidates(p_asset_id uuid)",
  "authz.request_assignment(OUT membership_id uuid, OUT tenant_id uuid, OUT role authz.membership_role, OUT staff_role authz.staff_role, OUT is_tenant_admin boolean)",
  "authz.request_support_grant(OUT grant_id uuid, OUT tenant_id uuid, OUT operator_id uuid, OUT expires_at timestamp with time zone)",
  "authz.staff_pending_support_mail()",
  "public.account_claim_status(p_tenant_id uuid)",
  "public.admin_comment_authors(p_user_ids uuid[])",
  "public.admin_missionary_directory_rows(p_limit integer, p_offset integer)",
  "public.admit_care_media_finalize(p_asset_id uuid)",
  "public.admit_donor_avatar_finalize(p_tenant_id uuid, p_asset_id uuid)",
  "public.caller_has_donor_history()",
  "public.caller_has_donor_history_at(p_tenant_id uuid)",
  "public.caller_is_platform_operator()",
  "public.check_staff_session(p_tenant_id uuid, p_touch boolean)",
  "public.create_crm_table_named_view(p_tenant_id uuid, p_table_id text, p_name text, p_is_default boolean, p_schema_version integer, p_pinned_action_id text, p_settings jsonb)",
  "public.crm_donor_giving_keys(p_tenant_id uuid, p_sort text, p_descending boolean, p_limit integer, p_after_value text, p_after_id uuid)",
  "public.crm_donor_posted_summaries(p_tenant_id uuid, p_donor_ids uuid[])",
  "public.crm_donor_text_page(p_tenant_id uuid, p_column text, p_descending boolean, p_limit integer)",
  "public.current_tenant_shell()",
  "public.current_user_in_suspended_organization(p_role text)",
  "public.current_user_memberships(target_tenant uuid)",
  "public.current_user_never_staff()",
  "public.current_user_organizations()",
  "public.current_user_suspended_donor_assignments()",
  "public.delete_crm_table_named_view(p_tenant_id uuid, p_table_id text, p_view_id text, p_next_default_view_id text)",
  "public.donor_annual_activity(p_year integer)",
  "public.donor_own_avatar_state()",
  "public.donor_own_donations(p_limit integer, p_offset integer)",
  "public.donor_own_feed_context()",
  "public.donor_own_gift_page(p_after text, p_limit integer)",
  "public.donor_own_giving_years()",
  "public.donor_own_lifetime()",
  "public.donor_own_news_opt_out()",
  "public.donor_own_pledges(p_limit integer)",
  "public.donor_own_receipt_file_download(p_posted_gift_id uuid)",
  "public.donor_own_receipt_file_projections(p_posted_gift_ids uuid[])",
  "public.donor_own_receipt_file_states(p_posted_gift_ids uuid[])",
  "public.donor_own_record()",
  "public.donor_own_refund_entry_count(p_posted_gift_ids uuid[])",
  "public.feed_post_authors(p_post_ids uuid[])",
  "public.fund_names_to_review()",
  "public.member_care_directory_rows(p_tenant_id uuid, p_personnel_id uuid, p_limit integer)",
  "public.missionary_giving_summary(p_since timestamp with time zone, p_month date)",
  "public.missionary_monthly_support(p_donor_ids uuid[])",
  "public.missionary_named_partners(p_donor_ids uuid[])",
  "public.missionary_own_donor_activities(p_donor_ids uuid[])",
  "public.missionary_own_follower_requests()",
  "public.missionary_own_legacy_adjustments(p_donation_ids uuid[])",
  "public.missionary_own_legacy_gifts()",
  "public.missionary_own_partners(p_donor_ids uuid[], p_limit integer, p_offset integer)",
  "public.missionary_own_pledge_rows(p_donor_ids uuid[], p_active_only boolean, p_after_id uuid, p_limit integer)",
  "public.missionary_own_tasks()",
  "public.missionary_own_workspace_record()",
  "public.missionary_partner_gifts(p_donor_id uuid)",
  "public.missionary_partner_kinds(p_donor_ids uuid[])",
  "public.missionary_partners_with_gifts(p_donor_ids uuid[])",
  "public.missionary_posted_effective_lines(p_date_from date)",
  "public.missionary_posted_gift_history(p_date_from date)",
  "public.missionary_posted_lines_page(p_from date, p_after_date date, p_after_gift_id uuid, p_after_line integer, p_take integer)",
  "public.missionary_recent_gifts()",
  "public.missionary_removed_update_readers(p_donor_ids uuid[])",
  "public.missionary_supporter_gifts(p_donor_id uuid)",
  "public.missionary_supporter_monthly(p_donor_ids uuid[])",
  "public.missionary_supporter_names(p_donor_ids uuid[])",
  "public.missionary_supporter_recent_gifts()",
  "public.missionary_supporter_requests()",
  "public.missionary_supporter_summary(p_since timestamp with time zone, p_month date)",
  "public.missionary_supporters(p_limit integer, p_offset integer)",
  "public.missionary_task_counts(p_day_start timestamp with time zone, p_day_end timestamp with time zone, p_donor_id uuid)",
  "public.missionary_task_page(p_view text, p_day_start timestamp with time zone, p_day_end timestamp with time zone, p_status text, p_type text, p_priority text, p_donor_id uuid, p_search text, p_after jsonb, p_limit integer)",
  "public.missionary_task_sort_key(p_status text, p_task_id uuid, p_before_id uuid, p_after_id uuid)",
  "public.missionary_tenant_directory(p_limit integer, p_offset integer)",
  "public.organization_website_host()",
  "public.own_login_mailbox()",
  "public.post_comments_for_reader(p_post_id uuid)",
  "public.posted_gift_anonymity_for_staff(p_posted_gift_ids uuid[])",
  "public.posted_gift_effective_lines_for_staff(p_donor_id uuid, p_fund_id uuid, p_missionary_id uuid, p_date_from date, p_date_to date)",
  "public.preview_worker_restriction(p_party_id uuid, p_security_level text, p_public_alias text, p_do_not_publish boolean)",
  "public.react_to_ministry_update(p_tenant_id uuid, p_post_id uuid, p_kind text)",
  "public.resolve_signed_in_media_tenant(p_asset_id uuid)",
  "public.resolve_staff_media_access(p_asset_id uuid)",
  "public.save_crm_tenant_table_default(p_tenant_id uuid, p_table_id text, p_pinned_action_id text, p_pinned_action_id_is_set boolean, p_schema_version integer, p_settings_patch jsonb)",
  "public.save_crm_user_table_preference(p_tenant_id uuid, p_table_id text, p_pinned_action_id text, p_pinned_action_id_is_set boolean, p_schema_version integer, p_settings_patch jsonb)",
  "public.set_donor_avatar(p_tenant_id uuid, p_asset_id uuid)",
  "public.site_pages_withdrawn_for_safety()",
  "public.staff_contribution_agreement(p_pledge_id uuid)",
  "public.staff_contribution_list(p_fund_ids uuid[], p_missionary_ids uuid[], p_receipt_statuses text[], p_donation_ids uuid[], p_statuses text[], p_donation_types text[], p_payment_methods text[], p_sources text[], p_gift_date_from date, p_gift_date_to date, p_amount_min numeric, p_amount_max numeric, p_anonymous_only boolean, p_search_pattern text, p_search_donor_ids uuid[], p_sort text, p_descending boolean, p_after_value text, p_after_id uuid, p_limit integer)",
  "public.staff_crm_person_record(p_donor_id uuid, p_limit integer)",
  "public.crm_derived_roles(p_tenant_id uuid, p_party_id uuid)",
  "public.crm_duplicate_pair(p_tenant_id uuid, p_pair_id uuid)",
  "public.crm_duplicate_pair_visible(p_pair_id uuid)",
  "public.crm_duplicate_pairs(p_tenant_id uuid, p_donor_id uuid, p_confidence text[], p_kinds text[], p_after_rank smallint, p_after_created_at timestamp with time zone, p_after_id uuid, p_limit integer)",
  "public.crm_relationship_list(p_tenant_id uuid, p_party_id uuid, p_term text, p_type_keys text[], p_state text, p_sort text, p_descending boolean, p_after_value text, p_after_key text, p_limit integer)",
  "public.staff_donor_activities(p_donor_id uuid, p_limit integer)",
  "public.staff_donor_intake_gifts(p_donor_id uuid, p_donation_ids uuid[], p_limit integer)",
  "public.staff_donor_legacy_gifts(p_donor_id uuid, p_after_id uuid, p_limit integer)",
  "public.staff_donor_recipient_anonymity(p_donor_ids uuid[])",
  "public.staff_filtered_contributions(p_fund_ids uuid[], p_missionary_ids uuid[], p_receipt_statuses text[])",
  "public.staff_gift_command_history(p_donation_id uuid, p_actions text[], p_limit integer)",
  "public.staff_gift_list(p_fund_ids uuid[], p_missionary_ids uuid[], p_receipt_statuses text[], p_donation_ids uuid[], p_statuses text[], p_donation_types text[], p_payment_methods text[], p_sources text[], p_gift_date_from date, p_gift_date_to date, p_amount_min numeric, p_amount_max numeric, p_anonymous_only boolean, p_search_pattern text, p_search_donor_ids uuid[], p_sort text, p_descending boolean, p_after_value text, p_after_id uuid, p_limit integer)",
  "public.staff_gift_receipt_attempt(p_staged_gift_id uuid, p_attempt_id uuid, p_parent_id uuid)",
  "public.staff_gift_commitment(p_donation_id uuid)",
  "public.staff_giving_months(p_from_month date, p_to_month date)",
  "public.staff_giving_report_snapshot(p_slice text, p_from date, p_to_exclusive date, p_filters jsonb, p_gift_limit integer)",
  "public.staff_monthly_gifts()",
  "public.staff_organization_funds_awaiting_review()",
  "public.staff_person_communications(p_donor_id uuid, p_limit integer)",
  "public.staff_pledge_givers(p_donor_id uuid)",
  "public.staff_post_authors(p_post_ids uuid[])",
  "public.staff_posted_contribution_rows(p_tenant_id uuid, p_donation_ids uuid[])",
  "public.staff_posted_lines_page(p_donor_id uuid, p_fund_id uuid, p_worker_id uuid, p_from date, p_to date, p_after_date date, p_after_gift_id uuid, p_after_line integer, p_take integer)",
  "public.staff_receipt_delivery_states(p_contribution_ids uuid[])",
  "public.staff_receipt_delivery_states(p_contribution_ids uuid[], p_include_attempts boolean)",
  "public.staff_receipt_file_projection(p_contribution_id uuid)",
  "public.staff_resolve_metrics_worker(p_identifier uuid)",
  "public.staff_staged_gift_holds(p_staged_gift_id uuid)",
  "public.staff_update_readers(p_worker_id uuid, p_search text, p_after_name text, p_after_id uuid, p_limit integer)",
  "public.staff_worker_legacy_gifts(p_worker_id uuid, p_since timestamp with time zone, p_donation_ids uuid[], p_after_created_at timestamp with time zone, p_after_id uuid, p_limit integer)",
  "public.start_donor_avatar_upload(p_tenant_id uuid, p_byte_size bigint, p_mime_type text)",
  "public.support_member_names(p_tenant_id uuid, p_profile_ids uuid[])",
  "public.tenant_member_directory(p_tenant_id uuid)",
  "public.tenant_member_directory(p_tenant_id uuid, p_profile_ids uuid[])",
  "public.tenant_membership_invitations(p_tenant_id uuid)",
  "public.tenant_membership_invitations_list(p_tenant_id uuid)",
  "public.tenant_support_access(p_tenant_id uuid)",
  "public.unreviewed_worker_security_levels()",
  "public.update_crm_table_named_view(p_tenant_id uuid, p_table_id text, p_view_id text, p_name text, p_name_is_set boolean, p_is_default boolean, p_is_default_is_set boolean, p_schema_version integer, p_pinned_action_id text, p_pinned_action_id_is_set boolean, p_settings jsonb, p_settings_is_set boolean)",
  "public.update_donor_portal_profile(p_tenant_id uuid, p_profile_patch jsonb, p_donor_patch jsonb)",
  "public.update_own_profile(p_tenant_id uuid, p_profile_patch jsonb, p_missionary_patch jsonb)",
  "public.web_studio_active_sites(p_tenant_id uuid)",
  "public.web_studio_address_source(p_tenant_id uuid, p_site_id uuid, p_release_id uuid)",
  "public.web_studio_address_targets(p_tenant_id uuid, p_site_id uuid, p_page_doc_id uuid, p_search text, p_offset integer)",
  "public.web_studio_old_addresses(p_tenant_id uuid, p_site_id uuid, p_page_doc_id uuid, p_offset integer)",
  "public.web_studio_fund_subject(p_tenant_id uuid, p_fund_id uuid)",
  "public.web_studio_links_to_page(p_tenant_id uuid, p_site_id uuid, p_page_doc_id uuid, p_hrefs text[])",
  "public.web_studio_live_site_pages(p_tenant_id uuid, p_site_id uuid, p_locale text)",
  "public.web_studio_menu_placements(p_tenant_id uuid, p_site_id uuid, p_page_doc_id uuid)",
  "public.web_studio_menu_placements_v2(p_tenant_id uuid, p_site_id uuid, p_page_doc_id uuid)",
  "public.web_studio_menu_preview(p_tenant_id uuid, p_site_id uuid, p_body jsonb)",
  "public.web_studio_missionary_subject(p_tenant_id uuid, p_missionary_id uuid)",
  "public.web_studio_organization_giving_fund(p_tenant_id uuid)",
  "public.web_studio_page_links(p_tenant_id uuid, p_site_id uuid, p_paths text[], p_page_doc_id uuid, p_parent_page_id uuid)",
  "public.web_studio_publish_hold(p_tenant_id uuid, p_doc_kind text, p_doc_id uuid)",
  "public.web_studio_publish_hosts(p_tenant_id uuid)",
  "public.web_studio_release_fund_unavailable(p_tenant_id uuid, p_release_id uuid)",
  "public.web_studio_release_standing(p_tenant_id uuid, p_release_ids uuid[])",
  "public.web_studio_site_live_host(p_tenant_id uuid, p_site_id uuid)",
  "public.worker_alias_warnings()",
  "public.worker_records(p_assignment_id uuid)",
  "public.worker_withdrawn_pages(p_party_id uuid)",
]);

/** Table privileges no Data API role may hold in `public`. */
const UNSAFE_TABLE_PRIVILEGES = [
  "TRUNCATE",
  "REFERENCES",
  "TRIGGER",
  "MAINTAIN",
];

/** Policy commands that only write; a signed-in one needs the grant for it. */
const WRITE_COMMANDS = new Set(["INSERT", "UPDATE", "DELETE"]);

/**
 * Tables in `public` with no tenant column whose rows reach their tenant
 * through a parent row (council R3): every signed-in policy on them is a
 * reviewed pin, and none of them may be published.
 */
export const PARENT_SCOPED_TABLES = [];

export const POSTED_IMMUTABLE_TABLES = Object.freeze([
  "posted_gifts",
  "posted_gift_lines",
  "posted_gift_entries",
  "gift_receipt_facts",
  "posted_gift_successors",
  "contribution_dating_facts",
]);

export const RETIRED_RLS_EXCEPTIONS = Object.freeze([
  Object.freeze({
    table: "contribution_refund_attempts",
    closedByMigration:
      "20261130051200_wp8b_2a_review_relink_approve_commands.sql",
    closedMarkerSql:
      "to_regprocedure('public.approve_and_post_staged_gift(uuid,uuid,timestamptz,uuid,text)') is not null",
  }),
  ...[
    "eve_notification_attempts",
    "eve_notification_channel_configs",
    "eve_notification_records",
    "eve_retention_holds",
    "eve_retention_lifecycle_events",
  ].map((table) =>
    Object.freeze({
      table,
      closedByMigration: "20261218020150_notification_lane_guard.sql",
      closedMarkerSql:
        "to_regprocedure('tenant_guard.expire_eve_notification_record(uuid,uuid)') is not null",
    }),
  ),
  ...["eve_audit_events", "eve_replay_artifacts"].map((table) =>
    Object.freeze({
      table,
      closedByMigration: "20261223010000_eve_retention_lane_guard.sql",
      closedMarkerSql:
        "to_regprocedure('tenant_guard.expire_eve_audit_event(uuid,uuid)') is not null",
    }),
  ),
  ...["eve_engineering_findings", "eve_notification_recipient_configs"].map(
    (table) =>
      Object.freeze({
        table,
        closedByMigration: "20261223020000_eve_notification_enqueue_guard.sql",
        closedMarkerSql:
          "to_regprocedure('tenant_guard.enqueue_eve_notification_record(uuid,uuid,text,text,uuid,jsonb,text,text,integer)') is not null",
      }),
  ),
  ...[
    "eve_action_approvals",
    "eve_admin_memory_entries",
    "eve_admin_memory_history",
    "eve_admin_memory_settings",
    "eve_ai_settings_grants",
    "eve_budget_usage_windows",
    "eve_engineering_monitor_configs",
    "eve_engineering_monitor_runs",
    "eve_launch_permission_grants",
    "eve_launch_reviews",
    "eve_model_policies",
    "eve_session_ownership",
    "eve_shared_context_claims",
    "eve_shared_context_conflicts",
    "eve_shared_context_resolutions",
  ].map((table) =>
    Object.freeze({
      table,
      closedByMigration: "20270137010000_wp4b_wave2b_eve.sql",
      closedMarkerSql:
        "to_regprocedure('tenant_guard.create_eve_admin_memory_entry(uuid,text,text,text,text,text,uuid)') is not null",
    }),
  ),
  ...[
    "email_template_system_bindings",
    "email_template_versions",
    "email_templates",
    "locations",
    "mission_control_automation_activity_logs",
    "mission_control_automation_rules",
    "workflow_notification_policies",
  ].map((table) =>
    Object.freeze({
      table,
      closedByMigration: "20270144010000_wp4b_wave3_settings_ops.sql",
      closedMarkerSql:
        "to_regprocedure('tenant_guard.upsert_admin_location(uuid,uuid,text,double precision,double precision,text,text,text,text)') is not null",
    }),
  ),
  ...[
    "contribution_operation_audit_events",
    "contribution_operation_batch_items",
    "contribution_operation_batches",
    "contribution_receipt_delivery_policies",
  ].map((table) =>
    Object.freeze({
      table,
      closedByMigration: "20270175010000_al2681_staff_money_commands.sql",
      closedMarkerSql:
        "to_regprocedure('tenant_guard.request_receipt_resend(uuid,uuid,uuid,uuid,text,text,jsonb)') is not null",
    }),
  ),
]);

export const POSTED_IMMUTABILITY_FUNCTION =
  "private.refuse_posted_fact_mutation()";

export const POSTED_IMMUTABILITY_FUNCTION_FILE =
  "20261130051000_wp8b_2a_posted_tables_and_ready_to_post.sql";

export const POSTED_IMMUTABILITY_FUNCTION_BODY = `BEGIN
  RAISE EXCEPTION 'posted_fact_immutable'
    USING ERRCODE = '23514',
          DETAIL = pg_catalog.format(
            '%s is refused on immutable table %I.%I.',
            TG_OP,
            TG_TABLE_SCHEMA,
            TG_TABLE_NAME
          );
END;`;

export const POSTED_IMMUTABILITY_SCAN_LIMIT =
  "Posted immutability limit: what no layer can see is a migration that changes posted rows and leaves the catalog as it found it, by any spelling (dynamic SQL / EXECUTE, or a disable and re-enable around a row change that the static scan misses); checking forward migrations for that is the one thing a migration reviewer must look for.";

const normalizePostedBody = (body) =>
  String(body ?? "")
    .replaceAll("\r\n", "\n")
    .trim();

export const TENANT_RLS_SCHEMAS = Object.freeze([
  "public",
  "authz",
  "private",
  "platform",
]);

const OTHER_SCHEMAS = new Set([
  "auth",
  "storage",
  "cms",
  "extensions",
  "supabase_migrations",
]);

const quoted = (names) => names.map((s) => `'${s}'`).join(", ");
const CALL_GAP = `(\\s|/\\*.*\\*/|--[^\\n]*\\n)*`;
const CALL_BODY = `(rp.prosrc || coalesce(pg_get_function_sqlbody(rp.oid), ''))`;
const PLAIN_NAME = `'^[a-z_][a-z0-9_]*$'`;

const NAME_AS_WRITTEN = (name) =>
  `regexp_replace(replace(${name}, '"', '""'), '([^[:alnum:]_])', '\\\\\\1', 'g')`;

const CALL_PATTERN = `${CALL_BODY}
                      ~* ('(^|[^a-z0-9_$."])"?' || ${NAME_AS_WRITTEN("qn.nspname")} || '"?${CALL_GAP}\\.${CALL_GAP}"?' || ${NAME_AS_WRITTEN("q.proname")} || '"?${CALL_GAP}\\(')`;

const CALL_MATCH = `qn.nspname not in ('pg_catalog', 'information_schema')
        and qn.nspname not like 'pg\\_%'
        and case when q.proname ~ ${PLAIN_NAME} and qn.nspname ~ ${PLAIN_NAME}
                 then case when ${CALL_BODY} !~* q.proname
                           then false
                           else ${CALL_PATTERN} end
                 else ${CALL_PATTERN} end`;

const UNQUALIFIED_CALL_PATTERN = `${CALL_BODY}
                      ~* ('(^|[^a-z0-9_$."])"?' || ${NAME_AS_WRITTEN("q.proname")} || '"?${CALL_GAP}\\(')`;

const UNQUALIFIED_CALL_MATCH = `qn.nspname not in ('pg_catalog', 'information_schema')
        and qn.nspname not like 'pg\\_%'
        and qn.nspname = any (rp.search_schemas)
        and case when q.proname ~ ${PLAIN_NAME}
                 then case when ${CALL_BODY} !~* q.proname
                           then false
                           else ${UNQUALIFIED_CALL_PATTERN} end
                 else ${UNQUALIFIED_CALL_PATTERN} end`;

const PARENT_SCOPED_SQL = `with recursive scoped(oid) as (
      select fk.conrelid
        from pg_constraint fk
       where fk.contype = 'f'
         and fk.conrelid <> 'public.tenants'::regclass
         and not exists (select 1 from pg_attribute a where a.attrelid = fk.conrelid
                           and a.attname = 'tenant_id' and a.attnum > 0 and not a.attisdropped)
         and (fk.confrelid = 'public.tenants'::regclass
              or exists (select 1 from pg_attribute a where a.attrelid = fk.confrelid
                           and a.attname = 'tenant_id' and a.attnum > 0 and not a.attisdropped))
      union
      select fk.conrelid
        from pg_constraint fk
        join scoped s on s.oid = fk.confrelid
       where fk.contype = 'f'
         and not exists (select 1 from pg_attribute a where a.attrelid = fk.conrelid
                           and a.attname = 'tenant_id' and a.attnum > 0 and not a.attisdropped))
    select oid from scoped`;

const PUBLIC_EXECUTE = `exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        where a.grantee = 0 and a.privilege_type = 'EXECUTE')`;

const SIGNATURE = `format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid))`;
const SEARCH_PATH = `(select substr(c, 13) from unnest(p.proconfig) c where c like 'search_path=%' limit 1)`;

/**
 * A function's text: its source, and the deparsed body of a SQL-standard
 * function (`BEGIN ATOMIC ... END` or `RETURN ...`), whose `prosrc` is empty.
 * The deparse qualifies a name the gate's session cannot see unqualified, and
 * `tenant_guard` and `platform` are never on that session's search path.
 */
const BODY = `(p.prosrc || coalesce(E'\\n' || pg_get_function_sqlbody(p.oid), ''))`;

export const STAFF_SESSION_LEAF =
  "private.staff_session_is_current(p_user_id uuid, p_session_id uuid)";

const STAFF_SESSION_LEAF_OID = `to_regprocedure('private.staff_session_is_current(uuid,uuid)')::oid`;

export const STAFF_SESSION_REACH_SQL = `coalesce((
    with recursive procs as materialized (
      select b.*, lower(b.body) as lbody, lower(b.proname) as lname
      from (
        select p.oid, n.nspname, p.proname, ${BODY} as body
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\\_%'
      ) b
    ),
    candidates as materialized (
      select c.oid as caller, q.oid as callee
      from procs c
      cross join lateral (
        select distinct m[1] as token
        from regexp_matches(c.lbody collate "C", '[a-z0-9_]+', 'g') m
      ) words
      join procs q on q.lname = words.token
      where q.proname ~ ${PLAIN_NAME} and q.nspname ~ ${PLAIN_NAME}
      union all
      select c.oid, q.oid
      from procs q join procs c on strpos(c.lbody, q.lname) > 0
      where q.proname !~ ${PLAIN_NAME} or q.nspname !~ ${PLAIN_NAME}
    ),
    up(oid) as (
      select ${STAFF_SESSION_LEAF_OID}
      union
      select c.oid
      from up u
      join procs q on q.oid = u.oid
      join candidates k on k.callee = q.oid
      join procs c on c.oid = k.caller and c.oid <> q.oid
      where strpos(c.lbody, q.lname) > 0
        and c.body ~* ('(^|[^a-z0-9_$."])"?' || q.nspname || '"?${CALL_GAP}\\.${CALL_GAP}"?' || q.proname || '"?${CALL_GAP}\\(')
    ),
    caller_marks as (
      select p.oid, jsonb_agg(distinct jsonb_build_object(
          'function', format('%I.%I(%s)', qn.nspname, q.proname, pg_get_function_identity_arguments(q.oid)),
          'volatility', q.provolatile,
          'parallel', q.proparallel)) as calls
      from up u
      join pg_proc p on p.oid = u.oid
      cross join lateral regexp_matches(
             regexp_replace(${BODY}, '/\\*.*?\\*/|--[^\\n]*', ' ', 'g'),
             '(?:"?([a-z_][a-z0-9_$]*)"?\\s*\\.\\s*)?"?([a-z_][a-z0-9_$]*)"?\\s*\\((\\s*\\))?', 'gi') m
      join pg_proc q on lower(q.proname) = lower(m[2])
        and case when m[3] is null then q.pronargs > 0 else q.pronargs = q.pronargdefaults end
      join pg_namespace qn on qn.oid = q.pronamespace and qn.nspname = coalesce(lower(m[1]), 'pg_catalog')
      where q.oid <> p.oid and (q.provolatile <> 'i' or q.proparallel <> 's')
      group by p.oid
    )
    select jsonb_agg(jsonb_build_object(
      'function', ${SIGNATURE},
      'leaf', p.oid = ${STAFF_SESSION_LEAF_OID},
      'volatility', p.provolatile,
      'parallel', p.proparallel,
      'calls', coalesce(c.calls, '[]'::jsonb)) order by n.nspname, p.proname, p.oid)
    from up u
    join pg_proc p on p.oid = u.oid
    join pg_namespace n on n.oid = p.pronamespace
    left join caller_marks c on c.oid = p.oid), '[]'::jsonb)`;

const API_ROLES = `unnest(array['authenticated', 'anon']) g(r)`;

const LOCKED_READ_COLUMNS_SQL = `coalesce((
    select jsonb_agg(jsonb_build_object(
      'column', l.name,
      'exists', a.attnum is not null,
      'readable_by', coalesce((
        select jsonb_agg(g.r order by g.r) from ${API_ROLES}
        where has_column_privilege(g.r, a.attrelid, a.attnum, 'SELECT')), '[]'::jsonb)) order by l.name)
    from unnest(array[${LOCKED_READ_COLUMNS.map((name) => `'${name}'`).join(", ")}]) l(name)
    left join pg_attribute a on a.attrelid = to_regclass('public.' || split_part(l.name, '.', 1))
      and a.attname = split_part(l.name, '.', 2) and a.attnum > 0 and not a.attisdropped), '[]'::jsonb)`;

const POLICY_REACHES = `(p.polroles @> array[0::oid]
             or exists (select 1 from unnest(p.polroles) x(rid)
                        where pg_has_role(g.r, x.rid, 'USAGE')))`;

const COMMAND_SCHEMA_PATTERN = COMMAND_SCHEMAS.join("|");

const POLICY_ADMITS = `exists (
         select 1 from pg_policy p
          where c.relrowsecurity
            and p.polpermissive
            and p.polrelid = c.oid
            and p.polcmd in ('*', case a.privilege_type
              when 'SELECT' then 'r' when 'INSERT' then 'a'
              when 'UPDATE' then 'w' when 'DELETE' then 'd' end::"char")
            and ${POLICY_REACHES})`;

/** The grant rule shared by table and column grants, for PUBLIC and each role anon or authenticated reaches. */
const UNADMITTED = `(
       a.privilege_type in (${quoted(UNSAFE_TABLE_PRIVILEGES)})
       or a.grantee = 0
       or c.relkind not in ('r', 'p')
       or not ${POLICY_ADMITS}
     )`;

const GRANT_SCHEMAS = [...TENANT_RLS_SCHEMAS, "tenant_guard"];
const RELATION_NAME = `case when n.nspname = 'public' then c.relname::text else n.nspname || '.' || c.relname end`;

const API_GRANTEES = `with recursive chain(r, oid, path, settable) as (
      select rolname::text, oid, rolname::text, true
        from pg_roles
       where rolname in ('authenticated', 'anon')
      union
      select chain.r, m.roleid, chain.path || ' > ' || m.roleid::regrole::text,
             chain.settable and m.set_option
        from chain
        join pg_auth_members m on m.member = chain.oid
       where m.inherit_option or (chain.settable and m.set_option)
    ),
    grantee(r, oid, path) as (
      select null::text, 0::oid, 'PUBLIC'::text
      union all
      (select distinct on (r, oid) r, oid, path
         from chain
        order by r, oid, length(path))
    )`;

/**
 * Grants in `public` that no use admits, on a relation or on one of its
 * columns: any privilege of PUBLIC; any of the unsafe privileges for anon or
 * authenticated; any of their privileges on a view, materialized view or
 * foreign table, which row security does not bind (a view runs with its
 * owner's rights); and their SELECT, INSERT, UPDATE or DELETE on a table where
 * no row-security policy admits that role for that command. A privilege counts
 * for anon or authenticated when it is held by the role itself or by a role it
 * reaches by SET ROLE hops then inherited ones, as Postgres honours them, the
 * owner's included, and only a policy that reaches anon or authenticated
 * admits it; `grantee` names the chain of memberships, as `authenticated > r`.
 * The table-level part is the post-assert of migration
 * 20261117034926_close_default_privileges_and_demo_grants.sql, which closed
 * those grants once; council round 2 (A3d) added views and column grants.
 */
export const UNADMITTED_TABLE_GRANTS_SQL = `${API_GRANTEES}
  select ${RELATION_NAME} as relation, null::text as "column", c.relkind::text as kind,
         g.path as grantee, a.privilege_type as privilege
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
    join grantee g on g.oid = a.grantee
   where n.nspname in (${quoted(GRANT_SCHEMAS)})
     and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and ${UNADMITTED}
  union all
  select ${RELATION_NAME}, att.attname::text, c.relkind::text, g.path, a.privilege_type
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute att on att.attrelid = c.oid and att.attnum > 0 and not att.attisdropped
    cross join lateral aclexplode(att.attacl) a
    join grantee g on g.oid = a.grantee
   where n.nspname in (${quoted(GRANT_SCHEMAS)})
     and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and ${UNADMITTED}`;

export const SERVICE_ROLE_EXCEPTIONS = Object.freeze({
  entries: Object.freeze([]),
});

const SERVICE_ROLE_PRIVILEGES = `(case when current_setting('server_version_num')::int >= 170000
             then array[${quoted(UNSAFE_TABLE_PRIVILEGES)}]
             else array[${quoted(UNSAFE_TABLE_PRIVILEGES.filter((p) => p !== "MAINTAIN"))}] end)`;

const SERVICE_ROLE_REACH = `pg_has_role('service_role', r.oid, 'USAGE') or pg_has_role('service_role', r.oid, 'SET')`;

const reachedBy = (check) =>
  `exists (select 1 from pg_roles r where (${SERVICE_ROLE_REACH}) and ${check})`;

export const SERVICE_ROLE_GRANTS_SQL = `select c.relname as relation, null::text as "column", c.relkind::text as kind, p.privilege
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    cross join unnest(${SERVICE_ROLE_PRIVILEGES}) as p(privilege)
   where n.nspname = 'public'
     and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and ${reachedBy("has_table_privilege(r.oid, c.oid, p.privilege)")}
  union all
  select c.relname, att.attname::text, c.relkind::text, 'REFERENCES'
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute att on att.attrelid = c.oid and att.attnum > 0 and not att.attisdropped
   where n.nspname = 'public'
     and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and not ${reachedBy("has_table_privilege(r.oid, c.oid, 'REFERENCES')")}
     and ${reachedBy("has_column_privilege(r.oid, c.oid, att.attnum, 'REFERENCES')")}`;

const SIGNED_IN_POLICIES_SQL = `coalesce((
    select jsonb_agg(jsonb_build_object(
      'table', ${RELATION_NAME},
      'policy', p.polname,
      'cmd', case p.polcmd when 'r' then 'SELECT' when 'a' then 'INSERT'
                           when 'w' then 'UPDATE' when 'd' then 'DELETE' else 'ALL' end,
      'roles', (select jsonb_agg(case r when 0 then 'public' else r::regrole::text end order by 1)
                  from unnest(p.polroles) r),
      'using', pg_get_expr(p.polqual, p.polrelid),
      'check', pg_get_expr(p.polwithcheck, p.polrelid),
      'granted', exists (
        select 1
        from ${API_ROLES}
        where ${POLICY_REACHES} and case p.polcmd
                when 'r' then has_any_column_privilege(g.r, c.oid, 'SELECT')
                when 'a' then has_any_column_privilege(g.r, c.oid, 'INSERT')
                when 'w' then has_any_column_privilege(g.r, c.oid, 'UPDATE')
                when 'd' then has_table_privilege(g.r, c.oid, 'DELETE')
                else has_any_column_privilege(g.r, c.oid, 'SELECT, INSERT, UPDATE')
                  or has_table_privilege(g.r, c.oid, 'DELETE') end),
      -- Council R3: whether the policy is permissive, and whether a signed-in
      -- role it names holds any write privilege, which a FOR ALL policy needs
      -- for its write half.
      'permissive', p.polpermissive,
      'writable', exists (
        select 1
        from ${API_ROLES}
        where ${POLICY_REACHES}
          and (has_any_column_privilege(g.r, c.oid, 'INSERT, UPDATE')
               or has_table_privilege(g.r, c.oid, 'DELETE')))) order by c.relname, p.polname)
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in (${quoted(TENANT_RLS_SCHEMAS)})
      -- Fixcheck F4: every policy a Data API role reaches, TO PUBLIC or to a
      -- role that authenticated or anon holds by membership.
      and exists (select 1 from ${API_ROLES} where ${POLICY_REACHES})), '[]'::jsonb)`;

export const DIRECT_READS_SQL = `select jsonb_build_object(
  'locked_read_columns', ${LOCKED_READ_COLUMNS_SQL},
  'policies', ${SIGNED_IN_POLICIES_SQL}) as snapshot`;

export const TENANT_RLS_CATALOG_SQL = `-- tenant-rls-catalog-gate:v1
with recursive policy_callers as materialized (
  select p.oid, p.prosrc,
         case when octet_length(b.body) = length(b.body) then lower(b.body collate "C") end as ascii_body,
         array(
           select coalesce(replace(sp[1], '""', '"'), lower(sp[2]))
           from unnest(coalesce(p.proconfig, array[]::text[])) cfg
           cross join lateral regexp_matches(substr(cfg, 13), '"((?:[^"]|"")*)"|([^,[:space:]"]+)', 'g') sp
           where cfg like 'search_path=%') as search_schemas
  from pg_proc p
  cross join lateral (select p.prosrc || coalesce(pg_get_function_sqlbody(p.oid), '') as body) b
),
callees as materialized (
  select q.oid, q.proname, q.pronamespace,
         q.proname ~ ${PLAIN_NAME} and n.nspname ~ ${PLAIN_NAME} as plain
  from pg_proc q join pg_namespace n on n.oid = q.pronamespace
  where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\\_%'
),
policy_fn_reach(root_oid, oid) as (
  select distinct d.refobjid, d.refobjid
  from pg_depend d
  where d.classid = 'pg_policy'::regclass
    and d.refclassid = 'pg_proc'::regclass
  union
  select r.root_oid, q.oid
  from policy_fn_reach r
  join policy_callers rp on rp.oid = r.oid
  join callees q on q.oid <> rp.oid
    and (rp.ascii_body is null or not q.plain or strpos(rp.ascii_body, q.proname) > 0)
  join pg_namespace qn on qn.oid = q.pronamespace
  where (${CALL_MATCH}) or (${UNQUALIFIED_CALL_MATCH})
),
posted_identities as (
  select c.oid,
         n.nspname as schema,
         c.relname as table_name,
         case
           when (n.nspname = 'public' and c.relname = 'posted_gifts')
             or (
               exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'source_occurrence_key')
               and exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'posting_kind')
               and exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'receipt_eligibility')
               and exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'posted_by_mode')
             )
             or exists (
               select 1 from pg_constraint con
               where con.conrelid = c.oid and con.conname = 'posted_gifts_source_occurrence_unique'
             )
             then 'posted_gifts'
           when (n.nspname = 'public' and c.relname = 'posted_gift_lines')
             or (
               exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'posted_gift_id')
               and exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'line_number')
               and exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'is_fee_cover')
               and exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'fund_id')
               and exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'missionary_id')
             )
             or exists (
               select 1 from pg_constraint con
               where con.conrelid = c.oid and con.conname = 'posted_gift_lines_gift_line_number_key'
             )
             then 'posted_gift_lines'
           when (n.nspname = 'public' and c.relname = 'posted_gift_entries')
             or (
               exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'posted_gift_id')
               and exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'posted_gift_line_id')
               and exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'entry_kind')
               and exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'amount_delta_cents')
               and exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'source_key')
             )
             or exists (
               select 1 from pg_constraint con
               where con.conrelid = c.oid and con.conname = 'posted_gift_entries_source_unique'
             )
             then 'posted_gift_entries'
           when (n.nspname = 'public' and c.relname = 'gift_receipt_facts')
             or (
               exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'posted_gift_id')
               and exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'receipt_number')
               and exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'facts_version')
               and exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'fact_reason')
               and exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attname = 'lines_snapshot')
             )
             or exists (
               select 1 from pg_constraint con
               where con.conrelid = c.oid and con.conname = 'gift_receipt_facts_gift_version_key'
             )
             then 'gift_receipt_facts'
           when (n.nspname = 'public' and c.relname = 'posted_gift_successors')
             or exists (select 1 from pg_attribute a where a.attrelid=c.oid and not a.attisdropped and a.attname='previous_id')
                and exists (select 1 from pg_attribute a where a.attrelid=c.oid and not a.attisdropped and a.attname='posted_gift_id')
                and exists (select 1 from pg_attribute a where a.attrelid=c.oid and not a.attisdropped and a.attname='command_digest')
             then 'posted_gift_successors'
           when (n.nspname = 'public' and c.relname = 'contribution_dating_facts')
             or exists (select 1 from pg_attribute a where a.attrelid=c.oid and not a.attisdropped and a.attname='supersedes_dating_fact_id')
                and exists (select 1 from pg_attribute a where a.attrelid=c.oid and not a.attisdropped and a.attname='posted_gift_id')
                and exists (select 1 from pg_attribute a where a.attrelid=c.oid and not a.attisdropped and a.attname='delivery_basis')
             then 'contribution_dating_facts'
         end as canonical
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r', 'p')
     and c.relpersistence <> 't'
     and n.nspname not in ('pg_catalog', 'information_schema')
     and n.nspname not like 'pg_%'
)
select jsonb_build_object(
  'tenant_keys', coalesce((select jsonb_agg(jsonb_build_object('table', n.nspname || '.' || r.relname, 'keyed', exists (
      select from pg_constraint fk join pg_attribute parent on parent.attrelid=fk.confrelid and parent.attname='id'
        where fk.contype='f' and fk.conrelid=r.oid and fk.conkey=array[a.attnum] and fk.confrelid='public.tenants'::regclass and fk.confkey=array[parent.attnum] and fk.convalidated
    ))) from pg_class r join pg_namespace n on n.oid=r.relnamespace join pg_attribute a on a.attrelid=r.oid and a.attname='tenant_id' and not a.attisdropped
    where r.relkind in ('r','p') and r.relpersistence <> 't'), '[]'::jsonb),
  'cms', (${CMS_CATALOG_SQL}),
  'payload_installed', to_regclass('cms.payload_migrations') is not null,
  -- AL-2671: every foreign key between two tables that both carry tenant_id,
  -- with its child columns and, in key order, each child column paired with
  -- the parent column it references (classifyTenantReferences judges scoped
  -- and covered from the pairs); and every composite ON DELETE SET NULL key,
  -- with its columns' nullability and the columns it names to null.
  'tenant_references', coalesce((
    with refs as (
      select c.conrelid, c.confrelid, c.conkey, c.confkey, c.conname,
             c.convalidated,
             cn.nspname || '.' || cr.relname as child,
             pn.nspname || '.' || pr.relname as parent
        from pg_constraint c
        join pg_class cr on cr.oid = c.conrelid
        join pg_namespace cn on cn.oid = cr.relnamespace
        join pg_class pr on pr.oid = c.confrelid
        join pg_namespace pn on pn.oid = pr.relnamespace
        join pg_attribute ct on ct.attrelid = c.conrelid and ct.attname = 'tenant_id' and not ct.attisdropped
        join pg_attribute pt on pt.attrelid = c.confrelid and pt.attname = 'tenant_id' and not pt.attisdropped
       where c.contype = 'f' and c.conparentid = 0
         and cn.nspname !~ '${EXCLUDED_SCHEMA_PATTERN}')
    select jsonb_agg(jsonb_build_object(
        'table', r.child,
        'constraint', r.conname,
        'columns', (select jsonb_agg(a.attname order by k.o)
                      from unnest(r.conkey) with ordinality k(n, o)
                      join pg_attribute a on a.attrelid = r.conrelid and a.attnum = k.n),
        'pairs', (select jsonb_agg(jsonb_build_array(ca.attname, pa.attname) order by k.o)
                    from unnest(r.conkey, r.confkey) with ordinality k(ck, pk, o)
                    join pg_attribute ca on ca.attrelid = r.conrelid and ca.attnum = k.ck
                    join pg_attribute pa on pa.attrelid = r.confrelid and pa.attnum = k.pk),
        'parent', r.parent,
        'convalidated', r.convalidated)
      order by r.child, r.conname)
      from refs r), '[]'::jsonb),
  'set_null_keys', coalesce((
    select jsonb_agg(jsonb_build_object(
        'table', n.nspname || '.' || r.relname,
        'constraint', c.conname,
        'columns', (select jsonb_agg(jsonb_build_object('name', a.attname, 'not_null', a.attnotnull) order by k.o)
                      from unnest(c.conkey) with ordinality k(n, o)
                      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n),
        'set_null_columns', (select jsonb_agg(a.attname order by k.o)
                      from unnest(c.confdelsetcols) with ordinality k(n, o)
                      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n))
      order by n.nspname, r.relname, c.conname)
      from pg_constraint c
      join pg_class r on r.oid = c.conrelid
      join pg_namespace n on n.oid = r.relnamespace
     where c.contype = 'f' and c.conparentid = 0 and c.confdeltype = 'n'
       and cardinality(c.conkey) > 1
       and n.nspname !~ '${EXCLUDED_SCHEMA_PATTERN}'), '[]'::jsonb),
  'receipt_reissue_exposures', coalesce((
    select jsonb_agg(jsonb_build_object('table','private.'||c.relname,'grantee',g.name))
      from pg_class c cross join (values ('anon'),('authenticated'),('service_role'),('tenant_guard')) g(name)
     where c.relnamespace='private'::regnamespace
       and c.relname in ('receipt_reissues','receipt_reissue_rollout','receipt_resend_authorizations')
       and (not c.relrowsecurity or not c.relforcerowsecurity
         or has_any_column_privilege(g.name,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
         or has_table_privilege(g.name,c.oid,'DELETE,TRUNCATE,TRIGGER'))
  ),'[]'::jsonb),
  'tenant_update_violations', coalesce((select jsonb_agg(jsonb_build_object('table',n.nspname||'.'||r.relname,'constraint',c.conname)) from pg_constraint c join pg_class r on r.oid=c.conrelid join pg_namespace n on n.oid=r.relnamespace where c.contype='f' and c.confrelid='public.tenants'::regclass and c.confupdtype not in ('a','r')),'[]'::jsonb),
  'tenant_delete_violations', coalesce((
    select jsonb_agg(jsonb_build_object('table', n.nspname || '.' || r.relname, 'constraint', c.conname) order by n.nspname,r.relname,c.conname)
    from pg_constraint c join pg_class r on r.oid=c.conrelid join pg_namespace n on n.oid=r.relnamespace
    where c.contype='f' and c.confrelid='public.tenants'::regclass and c.confdeltype <> 'r'
  ),'[]'::jsonb),
  'tables', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname,
      'table', c.relname,
      'tenant', exists (
        select 1 from pg_attribute a
        where a.attrelid = c.oid and a.attname = 'tenant_id'
          and a.attnum > 0 and not a.attisdropped),
      'rls', c.relrowsecurity,
      'force', c.relforcerowsecurity,
      'policies', (select count(*) from pg_policy p where p.polrelid = c.oid),
      'parent_scoped', c.oid in (${PARENT_SCOPED_SQL}),
      'owner', r.rolname,
      'owner_bypass', r.rolsuper or r.rolbypassrls) order by n.nspname, c.relname)
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_roles r on r.oid = c.relowner
    where c.relkind in ('r', 'p') and c.relpersistence <> 't'
      and (n.nspname in (${quoted(TENANT_RLS_SCHEMAS)}) or exists (
        select from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id'
          and a.attnum > 0 and not a.attisdropped))), '[]'::jsonb),
  'definers', coalesce((
    select jsonb_agg(jsonb_build_object(
      'function', ${SIGNATURE},
      'schema', n.nspname,
      'owner', r.rolname,
      'owner_bypass', r.rolsuper or r.rolbypassrls,
      'search_path', ${SEARCH_PATH},
      'volatility', p.provolatile,
      'public_execute', ${PUBLIC_EXECUTE},
      'anon_execute', has_function_privilege('anon', p.oid, 'EXECUTE'),
      'authenticated_execute', has_function_privilege('authenticated', p.oid, 'EXECUTE')) order by n.nspname, p.proname, p.oid)
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_roles r on r.oid = p.proowner
    where p.prosecdef
      and n.nspname in (${quoted(DEFINER_SCHEMAS)})), '[]'::jsonb),
  'callable_definers', coalesce((
    select jsonb_agg(jsonb_build_object(
      'function', ${SIGNATURE},
      'schema', n.nspname,
      'language', l.lanname,
      'definer', p.prosecdef,
      'body', ${BODY},
      'public_execute', ${PUBLIC_EXECUTE},
      'anon_execute', has_function_privilege('anon', p.oid, 'EXECUTE'),
      'authenticated_execute', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
      'anon_schema_usage', has_schema_privilege('anon', n.oid, 'USAGE'),
      'authenticated_schema_usage', has_schema_privilege('authenticated', n.oid, 'USAGE'))
      order by n.nspname, p.proname, p.oid)
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_language l on l.oid = p.prolang
    where p.prosecdef
      and p.prokind in ('f', 'p')
      and n.nspname !~ '${EXCLUDED_SCHEMA_PATTERN}'
      and not exists (
        select 1 from pg_depend d
        where d.classid = 'pg_proc'::regclass
          and d.objid = p.oid
          and d.deptype = 'e'
      )
      and (
        (has_schema_privilege('anon', n.oid, 'USAGE')
          and (has_function_privilege('anon', p.oid, 'EXECUTE') or ${PUBLIC_EXECUTE}))
        or (has_schema_privilege('authenticated', n.oid, 'USAGE')
          and (has_function_privilege('authenticated', p.oid, 'EXECUTE') or ${PUBLIC_EXECUTE}))
      )), '[]'::jsonb),
  'commands', coalesce((
    select jsonb_agg(jsonb_build_object(
      'function', ${SIGNATURE},
      'schema', n.nspname,
      'owner', r.rolname,
      'definer', p.prosecdef,
      'language', l.lanname,
      'settings', to_jsonb(coalesce(p.proconfig, '{}'::text[])),
      'body', ${BODY},
      'authenticated', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
      'service_role', has_function_privilege('service_role', p.oid, 'EXECUTE'),
      'anon', has_function_privilege('anon', p.oid, 'EXECUTE'),
      'public_execute', ${PUBLIC_EXECUTE}) order by n.nspname, p.proname, p.oid)
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_roles r on r.oid = p.proowner
    join pg_language l on l.oid = p.prolang
    where p.prokind in ('f', 'p')
      and (n.nspname in (${quoted(COMMAND_SCHEMAS)})
        or r.rolname = '${COMMAND_OWNER}')), '[]'::jsonb),
  -- Every function outside the command schemas whose text mentions one, or
  -- whose search path names one. The evaluator decides, with comments
  -- removed, which of them call into one (a comment inside a qualified name
  -- must not hide the call, and one that only names it must not count).
  'wrappers', coalesce((
    select jsonb_agg(jsonb_build_object(
      'function', ${SIGNATURE},
      'schema', n.nspname,
      'language', (select l.lanname from pg_language l where l.oid = p.prolang),
      'definer', p.prosecdef,
      'search_path', ${SEARCH_PATH},
      'settings', to_jsonb(coalesce(p.proconfig, '{}'::text[])),
      'body', ${BODY},
      'authenticated', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
      'anon', has_function_privilege('anon', p.oid, 'EXECUTE'),
      'service_role', has_function_privilege('service_role', p.oid, 'EXECUTE'),
      'public_execute', ${PUBLIC_EXECUTE}) order by n.nspname, p.proname, p.oid)
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where p.prokind in ('f', 'p')
      and n.nspname not in (${quoted(COMMAND_SCHEMAS)}, 'pg_catalog', 'information_schema')
      and n.nspname not like 'pg\\_toast%'
      and (${BODY} ~* '(${COMMAND_SCHEMA_PATTERN})'
        or ${SEARCH_PATH} ~* '(${COMMAND_SCHEMA_PATTERN})')), '[]'::jsonb),
  'agent_token_readers', coalesce((
    select jsonb_agg(jsonb_build_object(
      'function', ${SIGNATURE},
      'settings', to_jsonb(coalesce(p.proconfig, '{}'::text[])),
      'body', ${BODY}) order by n.nspname, p.proname, p.oid)
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where p.prokind in ('f', 'p')
      and has_function_privilege('service_role', p.oid, 'EXECUTE')
      and ${BODY} ~* 'agent_(tokens|authorization_requests)'), '[]'::jsonb),
  'agent_token_relations', coalesce((
    select jsonb_agg(jsonb_build_object(
      'relation', n.nspname || '.' || c.relname,
      'body', pg_get_ruledef(r.oid)) order by n.nspname, c.relname, r.rulename)
    from pg_rewrite r
    join pg_class c on c.oid = r.ev_class
    join pg_namespace n on n.oid = c.relnamespace
    where pg_get_ruledef(r.oid) ~* 'agent_(tokens|authorization_requests)'), '[]'::jsonb),
  'anchor_functions', coalesce((
    select jsonb_agg(jsonb_build_object(
      'function', ${SIGNATURE},
      'name', format('%s.%s', n.nspname, p.proname)) order by n.nspname, p.proname, p.oid)
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where format('%s.%s', n.nspname, p.proname) in (${quoted(WORKER_WRAPPER_ANCHOR_LOOKUPS)})), '[]'::jsonb),
  'grants', coalesce((
    select jsonb_agg(to_jsonb(g) order by g.relation, g.grantee, g.privilege)
    from (${UNADMITTED_TABLE_GRANTS_SQL}) g), '[]'::jsonb),
  'service_role_grants', coalesce((
    select jsonb_agg(to_jsonb(s) order by s.relation, s."column" nulls first, s.privilege)
    from (${SERVICE_ROLE_GRANTS_SQL}) s), '[]'::jsonb),
  'service_role_schemas', coalesce((
    select jsonb_agg(n.nspname order by n.nspname)
    from pg_namespace n
    where n.nspname !~ '${EXCLUDED_SCHEMA_PATTERN}'
      and ${reachedBy("has_schema_privilege(r.oid, n.oid, 'CREATE')")}), '[]'::jsonb),
  'locked_read_columns', ${LOCKED_READ_COLUMNS_SQL},
  -- AL-2675 (WP2b, second release): every policy signed-in users reach in
  -- public, as Postgres deparses it, the bodies of the request-tenant
  -- helpers, and the public tables in the Realtime publication. 'granted'
  -- says whether a signed-in role the policy names (authenticated, and anon
  -- too when it is TO public) holds the privilege its command needs, on the
  -- table or on any column of it, directly, through PUBLIC or a membership.
  'policies', ${SIGNED_IN_POLICIES_SQL},
  -- Council R12 (a): every overload of each request-tenant helper ('root'),
  -- and every function they reach through a qualified call in their text.
  'tenant_helpers', coalesce((
    with recursive reach(oid, root) as (
      select p.oid, true
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'authz'
        and p.proname in (${quoted(TENANT_HELPERS)})
      union
      select q.oid, false
      from reach r
      join policy_callers rp on rp.oid = r.oid
      join callees q on q.oid <> rp.oid
        and (rp.ascii_body is null or not q.plain or strpos(rp.ascii_body, q.proname) > 0)
      join pg_namespace qn on qn.oid = q.pronamespace
      where ${CALL_MATCH}
    )
    select jsonb_agg(jsonb_build_object(
      'function', ${SIGNATURE},
      'body', ${BODY},
      'search_path', ${SEARCH_PATH},
      'owner', pg_get_userbyid(p.proowner),
      'security_definer', p.prosecdef,
      'execute_grants', case when p.oid = to_regprocedure('private.staff_request_session_id()') then
        (select jsonb_agg((case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end ||
                           case when a.is_grantable then ' WITH GRANT OPTION' else '' end) order by 1)
         from aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) a where a.privilege_type='EXECUTE') end,
      'root', r.root) order by ${SIGNATURE})
    from (select oid, bool_or(root) as root from reach group by oid) r
    join pg_proc p on p.oid = r.oid
    join pg_namespace n on n.oid = p.pronamespace), '[]'::jsonb),
  'session_reader_callers', coalesce((
    select jsonb_agg(jsonb_build_object('function', ${SIGNATURE},
      'bodySha256', encode(sha256(convert_to(${BODY}, 'UTF8')), 'hex')) order by ${SIGNATURE})
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname not in ('pg_catalog','information_schema') and p.prokind in ('f','p')
      and (p.prosrc ~* '(^|[^a-z0-9_$])staff_request_session_id"?${CALL_GAP}[(]'
        or exists (select from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid
          and d.refclassid='pg_proc'::regclass and d.refobjid=to_regprocedure('private.staff_request_session_id()')))), '[]'::jsonb),
  -- AL-2671 (N6 tie-off, item 6): the staff session leaf and every function
  -- that reaches it through a qualified call, at any depth, each with its
  -- volatility and parallel marks and those of the functions it calls by
  -- name, an overload counting only when it takes as many arguments as the
  -- call can pass, none or some (an IMMUTABLE, PARALLEL SAFE callee can
  -- break neither rule). The rule: no function in the reach is marked
  -- stricter for volatility, or safer for parallel workers, than a function
  -- it calls. The reach is
  -- narrower than every path to the leaf: it does not walk a view, a policy,
  -- a call left unqualified for the search path to resolve, or a quoted name
  -- outside [a-z0-9_$], so a function that reaches the leaf only through one
  -- of those is not checked. Empty parentheses holding a nested block comment
  -- read as a call with arguments, so the zero-argument overload is missed
  -- there; no body writes one. auth.uid() is read as PARALLEL SAFE: its UNSAFE
  -- mark is Supabase's default, and it reads only the two token settings a
  -- parallel worker starts with (20261119135300, the reason recorded there).
  -- Only that exact zero-argument signature is excepted, since only its body
  -- was read; were a body of that name to depend on a worker's state, it
  -- would have to lose the exception.
  'staff_session_reach', ${STAFF_SESSION_REACH_SQL},
  'published', coalesce((
    select jsonb_agg(case when t.schemaname='public' then t.tablename::text
      else t.schemaname || '.' || t.tablename end order by t.schemaname, t.tablename)
    from pg_publication_tables t
    where t.schemaname in (${quoted(TENANT_RLS_SCHEMAS)})), '[]'::jsonb),
  -- AL-2675 (WP2c rest, pull request B): every policy of every schema, with
  -- the functions it depends on, and the text of each of those functions, so
  -- that no policy anywhere names the super-admin role, directly or through
  -- a function it calls, and no write policy calls the staff-read helper.
  'every_policy', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname,
      'table', c.relname,
      'policy', p.polname,
      'cmd', case p.polcmd when 'r' then 'SELECT' when 'a' then 'INSERT'
                           when 'w' then 'UPDATE' when 'd' then 'DELETE' else 'ALL' end,
      'roles', (select jsonb_agg(case r when 0 then 'public' else r::regrole::text end order by 1)
                  from unnest(p.polroles) r),
      'reaches_request_role', exists (select 1 from ${API_ROLES} where ${POLICY_REACHES}),
      'using', pg_get_expr(p.polqual, p.polrelid),
      'check', pg_get_expr(p.polwithcheck, p.polrelid),
      'functions', coalesce((
        select jsonb_agg(distinct r.oid::regprocedure::text)
        from pg_depend d
        join policy_fn_reach r on r.root_oid = d.refobjid
        where d.classid = 'pg_policy'::regclass and d.objid = p.oid
          and d.refclassid = 'pg_proc'::regclass), '[]'::jsonb))
      order by n.nspname, c.relname, p.polname)
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace), '[]'::jsonb),
  'policy_functions', coalesce((
    select jsonb_agg(jsonb_build_object(
      'function', f.oid::regprocedure::text,
      'signature', format('%I.%I(%s)', fn.nspname, f.proname, pg_get_function_identity_arguments(f.oid)),
      'schema', fn.nspname,
      'name', f.proname,
      'search_path', (select substr(c, 13) from unnest(f.proconfig) c where c like 'search_path=%' limit 1),
      'body', (f.prosrc || coalesce(E'\\n' || pg_get_function_sqlbody(f.oid), '')))
      order by f.oid::regprocedure::text)
    from pg_proc f
    join pg_namespace fn on fn.oid = f.pronamespace
    where f.oid in (select distinct oid from policy_fn_reach)), '[]'::jsonb),
  'retired_rls_exceptions_open', coalesce((
    select jsonb_agg(r.table_name order by r.table_name)
    from (values
      ${RETIRED_RLS_EXCEPTIONS.map((e) => `('${e.table}', ${e.closedMarkerSql})`).join(",\n      ")}
    ) as r(table_name, is_closed)
    where not r.is_closed), '[]'::jsonb),
  'posted_tables', coalesce((
    select jsonb_agg(jsonb_build_object(
      'canonical', pi.canonical,
      'schema', pi.schema,
      'table', pi.table_name,
      'oid', pi.oid::bigint)
      order by pi.canonical, pi.schema, pi.table_name)
    from posted_identities pi
    where pi.canonical is not null), '[]'::jsonb),
  'posted_immutability_expected', coalesce((
    select jsonb_agg(t.name order by t.ord)
    from (values
      (1, 'posted_gifts'),
      (2, 'posted_gift_lines'),
      (3, 'posted_gift_entries'),
      (4, 'gift_receipt_facts'),
      (5, 'posted_gift_successors'),
      (6, 'contribution_dating_facts')
    ) as t(ord, name)
    where (
      t.name in ('posted_gifts', 'posted_gift_lines', 'posted_gift_entries')
      and (
        to_regprocedure('private.refuse_posted_fact_mutation()') is not null
        or to_regprocedure('private.posted_gifts_insert_guard()') is not null
        or to_regprocedure('private.posted_gift_lines_balance_check()') is not null
        or to_regprocedure('public.approve_and_post_staged_gift(uuid,uuid,timestamptz,uuid,text)') is not null
        or exists (select 1 from posted_identities pi where pi.canonical is not null)
      )
    ) or (
      t.name = 'gift_receipt_facts'
      and (
        to_regclass('public.legal_entity_receipt_sequences') is not null
        or to_regprocedure('private.gift_receipt_facts_insert_guard()') is not null
        or to_regprocedure('public.set_legal_entity_tax_id(uuid,uuid,text,text)') is not null
        or to_regprocedure('public.approve_and_post_staged_gift(uuid,uuid,timestamptz,uuid,text)') is not null
        or exists (select 1 from posted_identities pi where pi.canonical = 'gift_receipt_facts')
      )
    ) or (t.name = 'posted_gift_successors' and (to_regprocedure('private.append_posted_gift_successor(uuid,integer,uuid,text,jsonb,text,boolean)') is not null
      or exists (select 1 from posted_identities pi where pi.canonical='posted_gift_successors')))
      or (t.name = 'contribution_dating_facts' and (to_regprocedure('private.contribution_dating_facts_insert_guard()') is not null
      or exists (select 1 from posted_identities pi where pi.canonical='contribution_dating_facts')))), '[]'::jsonb),
  'posted_triggers', coalesce((
    select jsonb_agg(jsonb_build_object(
      'table', pi.table_name,
      'table_schema', pi.schema,
      'table_oid', pi.oid::bigint,
      'trigger', t.tgname,
      'enabled', t.tgenabled::text,
      'timing', case
        when (t.tgtype & 2) <> 0 then 'BEFORE'
        when (t.tgtype & 64) <> 0 then 'INSTEAD OF'
        else 'AFTER'
      end,
      'level', case when (t.tgtype & 1) <> 0 then 'ROW' else 'STATEMENT' end,
      'events', array_remove(array[
        case when (t.tgtype & 8) <> 0 then 'DELETE' end,
        case when (t.tgtype & 4) <> 0 then 'INSERT' end,
        case when (t.tgtype & 32) <> 0 then 'TRUNCATE' end,
        case when (t.tgtype & 16) <> 0 then 'UPDATE' end
      ], null),
      'columns', coalesce((
        select array_agg(a.attname::text order by u.ord)
        from unnest(t.tgattr::int2[]) with ordinality as u(attnum, ord)
        join pg_attribute a on a.attrelid = pi.oid and a.attnum = u.attnum
      ), array[]::text[]),
      'has_when', (t.tgqual is not null),
      'deferrable', t.tgdeferrable,
      'definition', pg_get_triggerdef(t.oid),
      'function', format('%I.%I(%s)', tfn.nspname, tf.proname, pg_get_function_identity_arguments(tf.oid)),
      'function_owner', pr.rolname,
      'function_language', pl.lanname,
      'function_search_path', (select substr(cfg, 13) from unnest(tf.proconfig) cfg where cfg like 'search_path=%' limit 1),
      'function_body', (tf.prosrc || coalesce(E'\\n' || pg_get_function_sqlbody(tf.oid), '')))
      order by pi.schema, pi.table_name, t.tgname)
    from pg_trigger t
    join posted_identities pi on pi.oid = t.tgrelid
    join pg_proc tf on tf.oid = t.tgfoid
    join pg_namespace tfn on tfn.oid = tf.pronamespace
    join pg_roles pr on pr.oid = tf.proowner
    join pg_language pl on pl.oid = tf.prolang
    where pi.canonical is not null
      and not t.tgisinternal), '[]'::jsonb),
  'posted_mutation_grants', coalesce((
    select jsonb_agg(jsonb_build_object(
      'table', g.relname,
      'column', g.attname,
      'grantee', g.grantee,
      'privilege', g.privilege)
      order by g.relname, g.attname nulls first, g.grantee, g.privilege)
    from (
      select pi.canonical as relname, null::text as attname,
             case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end as grantee,
             a.privilege_type as privilege
        from posted_identities pi
        join pg_class c on c.oid = pi.oid
        cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
       where pi.canonical is not null
         and a.grantee <> c.relowner
         and a.privilege_type in ('UPDATE', 'DELETE', 'TRUNCATE')
      union all
      select pi.canonical as relname, att.attname::text,
             case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end,
             a.privilege_type
        from posted_identities pi
        join pg_class c on c.oid = pi.oid
        join pg_attribute att on att.attrelid = c.oid and att.attnum > 0 and not att.attisdropped
        cross join lateral aclexplode(att.attacl) a
       where pi.canonical is not null
         and a.grantee <> c.relowner
         and a.privilege_type in ('UPDATE', 'DELETE', 'TRUNCATE')
    ) g), '[]'::jsonb)
)::text;`;

const CATALOG_STATEMENT = TENANT_RLS_CATALOG_SQL.replace(
  "\n",
  "\nset local jit = off;\n",
);

export async function queryTenantRlsCatalog(client, { rowMode } = {}) {
  const results = await client.query({ text: CATALOG_STATEMENT, rowMode });

  if (
    !Array.isArray(results) ||
    results.length !== 2 ||
    results[0]?.command !== "SET" ||
    results[1]?.command !== "SELECT"
  ) {
    throw new Error(
      "the catalog statement should answer two results, the SET's and then the query's",
    );
  }

  return results[1];
}

/**
 * A function body with its comments removed and, with `blankStrings`, the
 * contents of every string literal removed too (quoted, E'' and dollar
 * quoted). It only finds where comments and literals start and end, so that a
 * call or an EXCEPTION clause cannot hide in, or be faked by, either.
 */
export function stripComments(
  body,
  { blankStrings = false, preserveWidth = false } = {},
) {
  const IDENT = /[A-Za-z0-9_$]/;
  const DOLLAR = /\$([A-Za-z_][A-Za-z0-9_]*)?\$/y;
  let out = "";
  let i = 0;

  while (i < body.length) {
    const two = body.slice(i, i + 2);

    if (two === "--") {
      const end = body.indexOf("\n", i);
      i = end === -1 ? body.length : end;
      continue;
    }

    if (two === "/*") {
      // Block comments nest in PostgreSQL.
      let depth = 0;

      do {
        const mark = body.slice(i, i + 2);

        if (mark === "/*") {
          depth += 1;
        } else if (mark === "*/") {
          depth -= 1;
        }

        i += mark === "/*" || mark === "*/" ? 2 : 1;
      } while (depth > 0 && i < body.length);

      out += " ";
      continue;
    }

    const ch = body[i];
    DOLLAR.lastIndex = i;

    const dollar =
      ch === "$" && !IDENT.test(body[i - 1] ?? "") ? DOLLAR.exec(body) : null;

    if (dollar) {
      const close = body.indexOf(dollar[0], i + dollar[0].length);
      const end = close === -1 ? body.length : close + dollar[0].length;
      out += blankStrings
        ? "''".padEnd(preserveWidth ? end - i : 2)
        : body.slice(i, end);
      i = end;
      continue;
    }

    if (ch === "'" || ch === '"') {
      const escapes =
        ch === "'" &&
        /[eE]/.test(body[i - 1] ?? "") &&
        !IDENT.test(body[i - 2] ?? "");

      let j = i + 1;

      while (j < body.length) {
        if (escapes && body[j] === "\\") {
          j += 2;
        } else if (body[j] === ch && body[j + 1] === ch) {
          j += 2;
        } else if (body[j] === ch) {
          break;
        } else {
          j += 1;
        }
      }

      out +=
        blankStrings && ch === "'"
          ? "''".padEnd(preserveWidth ? j + 1 - i : 2)
          : body.slice(i, j + 1);
      i = j + 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

const HUMAN_FIRST_STATEMENT =
  /^\s*(?:PERFORM\s+|[A-Za-z_][A-Za-z0-9_]*\s*:=\s*)tenant_guard\.(?:begin_human_command|begin_eve_operator_command|begin_donor_stop_command)\s*\(/i;

// The operator check is the whole initialiser: `... := platform.require_operator();`.
const OPERATOR_INITIALISER =
  /(?::=|=|\bDEFAULT\b)\s*platform\.require_operator\s*\(\s*\)\s*;/i;

/**
 * Whether the outer block of `main` (the text after its BEGIN) has an
 * EXCEPTION section. Nested blocks and CASE are tracked only to find where
 * the outer block's own section would start.
 */
export function outerBlockHasHandler(main) {
  const open = [];

  for (const [, word] of main.matchAll(
    /\b(BEGIN|CASE|END(?:\s+(?:IF|LOOP|CASE)\b)?|EXCEPTION\s+WHEN)\b/gi,
  )) {
    const w = word.toUpperCase().replaceAll(/\s+/g, " ");

    if (w === "BEGIN" || w === "CASE") {
      open.push(w);
    } else if (w === "END IF" || w === "END LOOP") {
      continue;
    } else if (w.startsWith("END")) {
      if (!open.length) {
        return false;
      }

      open.pop();
    } else if (!open.length) {
      return true;
    }
  }

  return false;
}

/**
 * Why a command-schema entry point does not open with its lane's check, or
 * null. A human entry point's first statement is the human preamble, outside
 * any EXCEPTION section; a platform command initialises a variable from the
 * operator check in its outer DECLARE section, where no handler of the
 * function can catch the refusal. Both are PL/pgSQL.
 */
export function laneCheckProblem({ schema, language, body }) {
  if (language !== "plpgsql") {
    return "is not PL/pgSQL";
  }

  // Quoted identifiers are names, never keywords: blanked to an identifier of
  // the same length, a quoted "end", "case" or "begin ..." can neither hide
  // the outer EXCEPTION section nor fake the start of the body.
  const text = stripComments(String(body ?? ""), {
    blankStrings: true,
  }).replaceAll(/"(?:[^"]|"")*"/g, (identifier) =>
    "_".repeat(identifier.length),
  );

  const begin = text.search(/\bBEGIN\b/i);

  if (begin < 0) {
    return "has no BEGIN";
  }

  const declare = text.slice(0, begin);
  const main = text.slice(begin + "BEGIN".length);

  if (schema === "platform") {
    return /^\s*DECLARE\b/i.test(declare) && OPERATOR_INITIALISER.test(declare)
      ? null
      : `does not initialise a variable from ${COMMAND_PREAMBLES.platform}) alone in its DECLARE section`;
  }

  const first = HUMAN_FIRST_STATEMENT.exec(main);

  if (!first) {
    return `does not call ${COMMAND_PREAMBLES.tenant_guard}...) as its first statement`;
  }

  // The statement ends right after the call: `PERFORM ... WHERE false`, or a
  // call inside a larger expression, need not call it at all.
  const close = closingParenthesis(main, first.index + first[0].length - 1);

  if (close < 0 || !/^\s*;/.test(main.slice(close + 1))) {
    return `does not end its first statement right after the call to ${COMMAND_PREAMBLES.tenant_guard}...)`;
  }

  if (outerBlockHasHandler(main)) {
    return "has an EXCEPTION section that encloses the preamble";
  }

  return null;
}

export function entryStatement(body) {
  const raw = stripComments(body);

  const masked = stripComments(raw, {
    blankStrings: true,
    preserveWidth: true,
  }).replaceAll(/"(?:[^"]|"")*"/g, (name) => "_".repeat(name.length));

  const begin = /\bBEGIN\b/i.exec(masked);

  if (!begin) {
    return null;
  }

  const start = begin.index + begin[0].length;

  return {
    raw: raw.slice(start),
    main: masked.slice(start),
    declarations: masked.slice(0, begin.index),
  };
}

/** The command-schema functions a body calls, as `schema.name`, comments ignored and dynamic SQL included. */
export function callsIntoCommandSchemas(body) {
  const calls = new Set();
  const text = stripComments(String(body ?? ""));

  const re = new RegExp(
    `(?:^|[^A-Za-z0-9_$."])"?(${COMMAND_SCHEMAS.join("|")})"?\\s*\\.\\s*"?([A-Za-z_][A-Za-z0-9_$]*)"?\\s*\\(`,
    "gi",
  );

  for (const [, schema, name] of text.matchAll(re)) {
    calls.add(`${schema.toLowerCase()}.${name.toLowerCase()}`);
  }

  return [...calls].sort();
}

/**
 * Whether a function body names a command schema as a qualifier
 * (`tenant_guard.`, `"platform" .`), comments ignored and strings included,
 * so that dynamic SQL counts.
 */
export function namesCommandSchema(body) {
  return new RegExp(
    `(?:^|[^A-Za-z0-9_$."])"?(?:${COMMAND_SCHEMAS.join("|")})"?\\s*\\.`,
    "i",
  ).test(stripComments(String(body ?? "")));
}

/** `auth.` (or `"auth".`) as a qualifier, not the tail of a longer name. */
const AUTH_QUALIFIER = /(?<![\w$."])"?auth"?\s*\.\s*"?[A-Za-z_]/i;

/**
 * Whether a function body names the `auth` schema: comments are ignored,
 * strings are not, so a call through dynamic SQL counts (AL-2674 A9).
 */
export function namesAuthSchema(body) {
  return AUTH_QUALIFIER.test(stripComments(String(body ?? "")));
}

/**
 * The schema names of a `search_path` setting as the catalog stores it
 * (`tenant_guard, public`, `"Odd Name", public`, `""`), unquoted.
 */
export function searchPathSchemas(searchPath) {
  if (typeof searchPath !== "string") {
    return [];
  }

  return (searchPath.match(/(?:"(?:[^"]|"")*"|[^,"])+/g) ?? [])
    .map((part) => part.trim())
    .map((part) =>
      /^"[\s\S]*"$/.test(part) ? part.slice(1, -1).replaceAll('""', '"') : part,
    )
    .filter(Boolean);
}

/** Why a search path is not fixed, or null: unset; not empty in a command schema; naming "$user" elsewhere. */
function searchPathProblem(schema, searchPath) {
  if (typeof searchPath !== "string") {
    return "unset";
  }

  if (COMMAND_SCHEMAS.includes(schema)) {
    return searchPath === '""' ? null : `${searchPath}, not empty`;
  }

  return searchPath.includes("$user") ? `${searchPath} names "$user"` : null;
}

function definerSearchPathProblem(searchPath) {
  if (typeof searchPath !== "string") {
    return "unset";
  }

  return searchPath === '""' ? null : searchPath;
}

export const CATALOG_RULES_SINCE = Object.freeze({
  DEFINER_SEARCH_PATH_EMPTY: "20270142010000",
  SAME_TENANT_KEYS: "20270152020000",
  DEFINER_CALLER_CHECK: "20270149010000",
  STORAGE_POLICY_TENANT_SCOPE: "20261119135300",
  DIRECT_READS: "20270357366598",
  TENANT_SCHEMAS: "20270357366616",
});

const MIGRATION_VERSION_RE = /^\d{14}$/;

export function catalogRuleHolds(rule, appliedThrough) {
  const since = CATALOG_RULES_SINCE[rule];

  if (since === undefined) {
    throw new Error(`unknown catalog rule ${rule}`);
  }

  if (appliedThrough === undefined) {
    return true;
  }

  if (
    typeof appliedThrough !== "string" ||
    !MIGRATION_VERSION_RE.test(appliedThrough)
  ) {
    throw new Error(
      `appliedThrough must be a 14-digit migration version, not ${JSON.stringify(appliedThrough)}`,
    );
  }

  return appliedThrough >= since;
}

/** Parses the exception list: { listed: Set<table>, failures }. */
/**
 * Walks deparsed policy text and calls `visit(index, depth)` for every
 * character outside single-quoted literals and double-quoted identifiers,
 * with the parenthesis depth before it.
 */
function walkExpression(text, visit) {
  let depth = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (ch === "'" || ch === '"') {
      const close = text.indexOf(ch, i + 1);
      i = close === -1 ? text.length : close;

      // A doubled quote inside a literal continues it.
      while (text[i + 1] === ch) {
        const next = text.indexOf(ch, i + 2);
        i = next === -1 ? text.length : next;
      }

      continue;
    }

    if (visit(i, depth) === false) {
      return;
    }

    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
    }
  }
}

function firstParenClosesAtEnd(s) {
  let closesAtEnd = true;
  walkExpression(s, (i, depth) => {
    if (s[i] === ")" && depth === 1 && i < s.length - 1) {
      closesAtEnd = false;

      return false;
    }
  });

  return closesAtEnd;
}

/** The text without the parentheses that enclose all of it. */
export function stripParens(text) {
  let s = text.trim();

  for (;;) {
    if (!s.startsWith("(") || !s.endsWith(")")) {
      return s;
    }

    if (!firstParenClosesAtEnd(s)) {
      return s;
    }

    s = s.slice(1, -1).trim();
  }
}

/** The operands of `text` joined at the top level by `op` ("AND" or "OR"). */
export function splitTopLevel(text, op) {
  const s = stripParens(text);
  const token = ` ${op} `;
  const parts = [];
  let start = 0;
  walkExpression(s, (i, depth) => {
    if (depth === 0 && s.startsWith(token, i)) {
      parts.push(s.slice(start, i));
      start = i + token.length;
    }
  });
  parts.push(s.slice(start));

  return parts.map((p) => p.trim());
}

const TRUE_LITERAL = /^(?:true|'(?:t|true|y|yes|on|1)'(?:::boolean)?)$/i;
const FALSE_LITERAL = /^(?:false|'(?:f|false|n|no|off|0)'(?:::boolean)?)$/i;
const TEXT_LITERAL = /^'((?:[^']|'')*)'(?:::text)?$/i;
const DECIMAL_LITERAL = /^(-?)(\d+)(?:\.(\d+))?$/;

const TYPED_LITERAL =
  /^'((?:[^']|'')*)'::(uuid|date|interval|time(?:stamp)?(?: with(?:out)? time zone)?|smallint|integer|bigint|numeric|real|double precision|bytea|character(?: varying)?|jsonb|inet|cidr|oid)$/i;

function booleanLiteral(text) {
  if (TRUE_LITERAL.test(text) || /^true::boolean$/i.test(text)) {
    return true;
  }

  if (FALSE_LITERAL.test(text) || /^false::boolean$/i.test(text)) {
    return false;
  }

  return null;
}

function decimalValue(match) {
  const whole = match[2].replace(/^0+(?=\d)/, "");
  const fraction = (match[3] ?? "").replace(/0+$/, "");

  return `${(whole === "0" && !fraction ? "" : match[1]) + whole}.${fraction}`;
}

function literalEquality(left, right) {
  const leftText = TEXT_LITERAL.exec(left);
  const rightText = TEXT_LITERAL.exec(right);

  if (leftText && rightText) {
    return leftText[1] === rightText[1];
  }

  const leftNumber = DECIMAL_LITERAL.exec(left);
  const rightNumber = DECIMAL_LITERAL.exec(right);

  if (leftNumber && rightNumber) {
    return decimalValue(leftNumber) === decimalValue(rightNumber);
  }

  const leftBool = booleanLiteral(left);
  const rightBool = booleanLiteral(right);

  if (leftBool !== null && rightBool !== null) {
    return leftBool === rightBool;
  }

  const leftTyped = TYPED_LITERAL.exec(left);
  const rightTyped = TYPED_LITERAL.exec(right);

  if (
    leftTyped &&
    rightTyped &&
    leftTyped[2].toLowerCase() === rightTyped[2].toLowerCase() &&
    leftTyped[1] === rightTyped[1]
  ) {
    return true;
  }

  return null;
}

export function constantBoolean(expr) {
  const s = stripParens(
    String(expr ?? "").replaceAll(
      /'(?:[^']|'')*'|"(?:[^"]|"")*"|\s+/g,
      (token) => (/^\s/.test(token) ? " " : token),
    ),
  );

  const literal = booleanLiteral(s);

  if (literal !== null) {
    return literal;
  }

  const ors = splitTopLevel(s, "OR");

  if (ors.length > 1) {
    const values = ors.map(constantBoolean);

    if (values.includes(true)) {
      return true;
    }

    return values.every((v) => v === false) ? false : null;
  }

  const ands = splitTopLevel(s, "AND");

  if (ands.length > 1) {
    const values = ands.map(constantBoolean);

    if (values.includes(false)) {
      return false;
    }

    return values.every((v) => v === true) ? true : null;
  }

  const negated = /^NOT ([\s\S]+)$/i.exec(s);

  if (negated) {
    const value = constantBoolean(negated[1]);

    return value === null ? null : !value;
  }

  const sides = splitTopLevel(s, "=").map((side) => stripParens(side));

  if (sides.length === 2) {
    return literalEquality(sides[0], sides[1]);
  }

  const coalesce = /^COALESCE\s*(\([\s\S]*\))$/i.exec(s);

  if (coalesce && stripParens(coalesce[1]) !== coalesce[1]) {
    const args = coalesce[1].slice(1, -1);
    let start = 0;
    const operands = [];
    walkExpression(args, (index, depth) => {
      if (depth === 0 && args[index] === ",") {
        operands.push(args.slice(start, index));
        start = index + 1;
      }
    });
    operands.push(args.slice(start));

    for (const operand of operands) {
      if (/^NULL(?:::boolean)?$/i.test(stripParens(operand))) {
        continue;
      }

      return constantBoolean(operand);
    }
  }

  return null;
}

function admitsOnly(expr, conditions) {
  const s = stripParens(expr);

  if (conditions.includes(s)) {
    return true;
  }

  const ors = splitTopLevel(s, "OR");

  if (ors.length > 1) {
    return ors.every((branch) => admitsOnly(branch, conditions));
  }

  const ands = splitTopLevel(s, "AND");

  return ands.length > 1 && ands.some((term) => admitsOnly(term, conditions));
}

export const tenantBound = (expr) => admitsOnly(expr, [TENANT_CONDITION]);

const STAFF_READ_CONDITION = `SELECT ${STAFF_READ_HELPER}() AS staff_read`;

const admitsStaffOnly = (p) =>
  admitsOnly(p.using ?? "true", [STAFF_READ_CONDITION]);

const DIRECT_READ_REMEDY =
  "donors and missionaries read these rows through the gated readers (docs/security/tenant-read-floor.md)";

export function evaluateDirectReads(snapshot) {
  const failures = [];
  const fail = (code, table, detail) => failures.push({ code, table, detail });

  const columns = new Map(
    snapshot.locked_read_columns.map((row) => [row.column, row]),
  );

  for (const name of LOCKED_READ_COLUMNS) {
    const row = columns.get(name);
    const [table] = name.split(".");

    if (!row?.exists) {
      fail(
        "LOCKED_READ_COLUMN_MISSING",
        table,
        `public.${name} is not in the catalog: correct LOCKED_READ_COLUMNS in ${CATALOG_GATE_PATH}, so the rule still holds the column it was written for`,
      );
    } else if (row.readable_by.length > 0) {
      fail(
        "LOCKED_READ_COLUMN_GRANTED",
        table,
        `${row.readable_by.join(" and ")} may SELECT public.${name}, by a grant on the column or on the whole table: LOCKED_READ_COLUMNS in ${CATALOG_GATE_PATH} leaves it to the gated readers`,
      );
    }
  }

  for (const table of STAFF_ONLY_READS) {
    const reads = (snapshot.policies ?? []).filter(
      (p) =>
        p.table === table &&
        p.permissive !== false &&
        (p.cmd === "SELECT" || p.cmd === "ALL"),
    );

    if (reads.length === 0) {
      fail(
        "DIRECT_READ_POLICY_MISSING",
        table,
        `no signed-in policy governs reads of public.${table}: correct STAFF_ONLY_READS in ${CATALOG_GATE_PATH}, so the rule still holds the table it was written for`,
      );
    }

    for (const p of reads) {
      if (!isPlainDeny(p) && !admitsStaffOnly(p)) {
        fail(
          "DIRECT_READ_WIDENED",
          table,
          `policy "${p.policy}" admits a caller without ${STAFF_READ_HELPER}(), and STAFF_ONLY_READS in ${CATALOG_GATE_PATH} lists the table: ${DIRECT_READ_REMEDY}`,
        );
      }
    }
  }

  return failures;
}

const namesSuperAdmin = (text) => /super_admin/i.test(text ?? "");
const STAFF_READ_CALL = /\bauthz\s*\.\s*staff_read\s*\(/i;

const BARE_STAFF_CHECK =
  /\bauthz\.assignment_is\(\s*'staff'::authz\.membership_role\s*(?:,\s*NULL(?:::authz\.staff_role\[\])?\s*)?\)/i;

/**
 * The calls of `authz` helpers in a deparsed policy expression that run once
 * for every row: a call that is not the whole of its own sub-select, or whose
 * arguments name anything but constants, casts and other whole sub-selects
 * of helpers (record D-25; TP1 section 8, item 1).
 */
export function perRowLookups(expr) {
  const found = [];
  const s = expr;
  // Council R12 (b): `auth.` calls too, such as a bare auth.uid() compared
  // with a column, which runs once for every row.
  const CALL = /(?:authz|auth)\.([A-Za-z_][A-Za-z0-9_$]*)\s*\(/y;
  walkExpression(s, (i) => {
    // A call, not a type in a cast ('staff'::authz.membership_role).
    if (/[A-Za-z0-9_$.":]/.test(s[i - 1] ?? "")) {
      return;
    }

    CALL.lastIndex = i;
    const m = CALL.exec(s);

    if (!m) {
      return;
    }

    const open = i + m[0].length - 1;
    const name = m[1];
    let close = -1;
    walkExpression(s.slice(open), (j, depth) => {
      if (s[open + j] === ")" && depth === 1) {
        close = open + j;

        return false;
      }
    });
    const call = s.slice(i, close + 1);

    const wrapped =
      /\(\s*SELECT\s+$/.test(s.slice(0, i)) &&
      s.startsWith(` AS ${name})`, close + 1);

    const args = s
      .slice(open + 1, close)
      .replaceAll(
        /\(\s*SELECT\s+authz\.[a-z_]+\([^()]*\)\s+AS\s+[a-z_]+\)/g,
        "",
      )
      .replaceAll(/'(?:[^']|'')*'/g, "")
      .replaceAll(/::[A-Za-z_][\w.]*(\[\])?/g, "")
      .replaceAll(/\b(ARRAY|NULL|true|false)\b/g, "");

    if (!wrapped || /[A-Za-z_]/.test(args)) {
      found.push(call);
    }
  });

  return found;
}

const readsTokenClaim = (text) =>
  /auth\.jwt\s*\(|app_metadata|request\.jwt\.claims?\b|request_claims\s*\(/i.test(
    text ?? "",
  );

const SUBJECT_FROM_CLAIMS =
  /\(?\s*(?:nullif\s*\(\s*)?current_setting\s*\(\s*'request\.jwt\.claims'\s*(?:,\s*(?:true|false)\s*)?\)\s*(?:,\s*''\s*\)\s*)?\)?\s*::\s*jsonb?\s*->>\s*'([^']*)'/gi;

function readsClaimBeyondSubject(text = "") {
  if (
    /auth\.jwt\s*\(|app_metadata|user_metadata|request_claims\s*\(/i.test(text)
  ) {
    return true;
  }

  if (/request\.jwt\.claim\.(?!sub\b)[a-z_]/i.test(text)) {
    return true;
  }

  return /request\.jwt\.claims\b/i.test(
    text.replaceAll(SUBJECT_FROM_CLAIMS, (match, key) =>
      key === "sub" ? " " : match,
    ),
  );
}

const VOLATILITY = {
  i: { rank: 0, name: "IMMUTABLE" },
  s: { rank: 1, name: "STABLE" },
  v: { rank: 2, name: "VOLATILE" },
};

const PARALLEL = {
  s: { rank: 0, name: "PARALLEL SAFE" },
  r: { rank: 1, name: "PARALLEL RESTRICTED" },
  u: { rank: 2, name: "PARALLEL UNSAFE" },
};

const PARALLEL_SAFE_DESPITE_DEFAULT_MARK = new Set(["auth.uid()"]);

const parallelOf = (callee) =>
  PARALLEL_SAFE_DESPITE_DEFAULT_MARK.has(callee.function)
    ? "s"
    : callee.parallel;

export function staffSessionMarkingProblems(reach) {
  const leaf = reach.find((f) => f.leaf);

  if (!leaf) {
    return [
      {
        code: "STAFF_SESSION_LEAF_MISSING",
        function: STAFF_SESSION_LEAF,
        detail: "the staff session leaf is missing",
      },
    ];
  }

  const problems = [];

  for (const f of reach) {
    for (const callee of f.calls) {
      if (VOLATILITY[f.volatility].rank < VOLATILITY[callee.volatility].rank) {
        problems.push({
          code: "STAFF_SESSION_MARKED_STRICTER",
          function: f.function,
          detail: `marked ${VOLATILITY[f.volatility].name} but calls ${callee.function}, marked ${VOLATILITY[callee.volatility].name}`,
        });
      }
    }

    for (const callee of f.calls) {
      if (PARALLEL[f.parallel].rank < PARALLEL[parallelOf(callee)].rank) {
        problems.push({
          code: "STAFF_SESSION_PARALLEL_SAFER",
          function: f.function,
          detail: `marked ${PARALLEL[f.parallel].name} but calls ${callee.function}, marked ${PARALLEL[callee.parallel].name}`,
        });
      }
    }
  }

  return problems;
}

function reviewedSessionReader(review, helpers, catalogCallers, failFn) {
  if (review === undefined) {
    return null;
  }

  const entry =
    Array.isArray(review?.entries) && review.entries.length === 1
      ? review.entries[0]
      : null;

  if (
    entry?.signature !== SESSION_READER ||
    typeof entry.bodySha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(entry.bodySha256) ||
    typeof entry.reason !== "string" ||
    !entry.reason.trim() ||
    typeof entry.review !== "string" ||
    !entry.review.trim() ||
    !Array.isArray(entry.callers) ||
    entry.callers.length === 0 ||
    entry.callers.some(
      (c) =>
        typeof c?.signature !== "string" ||
        !c.signature.trim() ||
        !/^[a-f0-9]{64}$/.test(c.bodySha256),
    ) ||
    new Set(entry.callers.map((c) => c.signature)).size !==
      entry.callers.length ||
    !(Number.isSafeInteger(entry.pullRequest) && entry.pullRequest > 0)
  ) {
    failFn(
      "SESSION_CLAIM_REVIEW_MALFORMED",
      SESSION_READER,
      "expected one named reader, its body digest and its review record",
    );

    return null;
  }

  const reader = helpers.find(
    (h) => h.root === false && h.function === SESSION_READER,
  );

  if (!reader) {
    failFn(
      "SESSION_CLAIM_READER_STALE",
      SESSION_READER,
      "the reviewed reader is no longer reached",
    );

    return null;
  }

  if (
    reader.owner !== "postgres" ||
    reader.security_definer !== false ||
    !Array.isArray(reader.execute_grants) ||
    reader.execute_grants.length !== 2 ||
    !reader.execute_grants.includes("postgres") ||
    !reader.execute_grants.includes("tenant_guard") ||
    createHash("sha256").update(reader.body).digest("hex") !== entry.bodySha256
  ) {
    failFn(
      "SESSION_CLAIM_READER_CHANGED",
      SESSION_READER,
      "the reader body, owner, security mode or EXECUTE grants differ from review",
    );
  }

  const expected = new Map(
    entry.callers.map((c) => [c.signature, c.bodySha256]),
  );

  const observed = new Set();
  const checked = new Set();

  const helperCallers = helpers
    .filter((h) =>
      /\bstaff_request_session_id"?\s*\(/i.test(stripComments(h.body)),
    )
    .map((h) => ({
      function: h.function,
      bodySha256: createHash("sha256").update(h.body).digest("hex"),
    }));

  for (const caller of [...(catalogCallers ?? []), ...helperCallers]) {
    const identity = JSON.stringify([caller.function, caller.bodySha256]);

    if (checked.has(identity)) {
      continue;
    }

    checked.add(identity);
    observed.add(caller.function);

    if (!expected.has(caller.function)) {
      failFn(
        "SESSION_CLAIM_CALLER_UNREVIEWED",
        caller.function,
        "a caller of the session reader needs its own review",
      );
    } else if (expected.get(caller.function) !== caller.bodySha256) {
      failFn(
        "SESSION_CLAIM_CALLER_CHANGED",
        caller.function,
        "the caller body differs from its reviewed digest",
      );
    }
  }

  for (const signature of expected.keys()) {
    if (!observed.has(signature)) {
      failFn(
        "SESSION_CLAIM_CALLER_STALE",
        signature,
        "the reviewed function no longer calls the reader",
      );
    }
  }

  return reader;
}

const SESSION_ID_FROM_CLAIMS =
  /\bNULLIF\s*\(\s*pg_catalog\.current_setting\s*\(\s*'request\.jwt\.claims'\s*,\s*true\s*\)\s*,\s*''\s*\)\s*::\s*jsonb\s*->>\s*'session_id'/g;

/**
 * What a policy effectively admits for its command, as Postgres reads it
 * (council R2): a missing USING is true for every row, a missing WITH CHECK
 * is the USING. SELECT and DELETE are judged by their USING, INSERT by its
 * WITH CHECK, UPDATE and FOR ALL by both.
 */
export function effectivePredicates(p) {
  const using = p.using ?? "true";
  const check = p.check ?? using;

  if (p.cmd === "SELECT" || p.cmd === "DELETE") {
    return [using];
  }

  if (p.cmd === "INSERT") {
    return [check];
  }

  return using === check ? [using] : [using, check];
}

/** A policy that admits nothing: `false` for every command it governs. */
const isPlainDeny = (p) =>
  effectivePredicates(p).every((e) => stripParens(e) === "false");

const sortedRoles = (roles) => [...(roles ?? [])].map(String).sort();

/** Whether a pinned entry still describes the policy: text, command, roles and kind. */
function pinMatches(entry, p) {
  return (
    (entry.using ?? null) === (p.using ?? null) &&
    (entry.check ?? null) === (p.check ?? null) &&
    entry.cmd === p.cmd &&
    entry.permissive === p.permissive &&
    JSON.stringify(sortedRoles(entry.roles)) ===
      JSON.stringify(sortedRoles(p.roles))
  );
}

/**
 * Parses the reviewed policy exceptions: { listed: Map<"table|policy", entry>,
 * failures }. Each entry names a table and policy, the exact deparsed `using`
 * and `check` text it is reviewed with (null when the policy has none), its
 * command, its roles and whether it is permissive (council R3), and a reason.
 */
function readPolicyExceptions(exceptions, allSchemas) {
  const failures = [];
  const listed = new Map();

  const malformed = (detail, table) =>
    failures.push({ code: "POLICY_EXCEPTIONS_MALFORMED", table, detail });

  if (exceptions instanceof Error) {
    malformed(exceptions.message);
  } else if (Array.isArray(exceptions?.entries)) {
    for (const [i, entry] of exceptions.entries.entries()) {
      const key = `${entry?.table}|${entry?.policy}`;

      if (
        typeof entry?.table !== "string" ||
        typeof entry?.policy !== "string"
      ) {
        malformed(`entry ${i} has no table or policy`);
      } else if (!allSchemas && entry.table.includes(".")) {
        continue;
      } else if (listed.has(key)) {
        malformed(`duplicate entry ${i}`, entry.table);
      } else if (typeof entry.reason !== "string" || !entry.reason.trim()) {
        malformed(`entry ${i} has no reason`, entry.table);
      } else if (!("using" in entry) || !("check" in entry)) {
        malformed(`entry ${i} has no using or check text`, entry.table);
      } else if (
        typeof entry.cmd !== "string" ||
        !Array.isArray(entry.roles) ||
        !entry.roles.every((r) => typeof r === "string") ||
        typeof entry.permissive !== "boolean"
      ) {
        malformed(
          `entry ${i} does not pin its command, roles and permissive flag`,
          entry.table,
        );
      } else {
        listed.set(key, entry);
      }
    }
  } else {
    malformed("expected an object with an entries array");
  }

  return { listed, failures };
}

function canonicalException(name) {
  const parts = name.split(".");
  const table = parts.pop();

  return (
    /^[a-z][a-z0-9_]*$/.test(table) &&
    (parts.length === 0 ||
      (parts.length === 1 &&
        parts[0] !== "public" &&
        TENANT_RLS_SCHEMAS.includes(parts[0])))
  );
}

function readExceptions(exceptions, allSchemas) {
  const failures = [];
  const listed = new Set();

  const malformed = (detail, table) =>
    failures.push({ code: "EXCEPTIONS_MALFORMED", table, detail });

  if (exceptions instanceof Error) {
    malformed(exceptions.message);
  } else if (Array.isArray(exceptions?.entries)) {
    for (const [i, entry] of exceptions.entries.entries()) {
      const table = entry?.table;

      if (typeof table !== "string" || !table) {
        malformed(`entry ${i} has no table`);
      } else if (!canonicalException(table)) {
        malformed(
          `entry ${i} must name a public table bare or qualify an enabled schema`,
          table,
        );
      } else if (!allSchemas && table.includes(".")) {
        continue;
      } else if (listed.has(table)) {
        malformed(`duplicate entry ${i}`, table);
      } else {
        listed.add(table);
      }
    }
  } else {
    malformed("expected an object with an entries array");
  }

  return { listed, failures, usable: Array.isArray(exceptions?.entries) };
}

/**
 * Parses the anon allowlist: { allowed: Set<function signature>, failures }.
 * Each entry names a function as the catalog prints it (`schema.name(args)`),
 * with a reason and its reviewer.
 */
function readAnonAllowlist(allowlist) {
  const failures = [];
  const allowed = new Set();

  const malformed = (detail, fn) =>
    failures.push({ code: "ANON_ALLOWLIST_MALFORMED", function: fn, detail });

  if (allowlist instanceof Error) {
    malformed(allowlist.message);
  } else if (Array.isArray(allowlist?.entries)) {
    for (const [i, entry] of allowlist.entries.entries()) {
      const fn = entry?.function;

      if (typeof fn !== "string" || !fn) {
        malformed(`entry ${i} has no function`);
      } else if (allowed.has(fn)) {
        malformed(`duplicate entry ${i}`, fn);
      } else if (typeof entry.reason !== "string" || !entry.reason.trim()) {
        malformed(`entry ${i} has no reason`, fn);
      } else {
        allowed.add(fn);
      }
    }
  } else {
    malformed("expected an object with an entries array");
  }

  return { allowed, failures };
}

const serviceRoleKey = ({ relation, column, privilege }) =>
  `${relation}|${column ?? ""}|${privilege}`;

function readServiceRoleExceptions(list) {
  const failures = [];
  const listed = new Map();

  const malformed = (detail, table) =>
    failures.push({ code: "SERVICE_ROLE_EXCEPTIONS_MALFORMED", table, detail });

  const named = (value) => typeof value === "string" && value.trim() !== "";

  if (list instanceof Error) {
    malformed(list.message);
  } else if (Array.isArray(list?.entries)) {
    for (const [i, entry] of list.entries.entries()) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        malformed(`entry ${i} is not an object`);
        continue;
      }

      const onSchema = named(entry.schema);
      const onRelation = named(entry.relation);
      const name = onSchema ? entry.schema : entry.relation;
      const key = onSchema ? `schema ${entry.schema}` : serviceRoleKey(entry);

      if (onSchema === onRelation) {
        malformed(
          `entry ${i} names neither or both of relation and schema`,
          name,
        );
      } else if (
        onSchema
          ? entry.privilege !== "CREATE" || "column" in entry
          : !UNSAFE_TABLE_PRIVILEGES.includes(entry.privilege) ||
            !(entry.column === undefined || named(entry.column))
      ) {
        malformed(
          `entry ${i} must name one of ${UNSAFE_TABLE_PRIVILEGES.join(", ")} on a relation (a column for REFERENCES only), or CREATE on a schema`,
          name,
        );
      } else if (
        entry.column !== undefined &&
        entry.privilege !== "REFERENCES"
      ) {
        malformed(`entry ${i} names a column for ${entry.privilege}`, name);
      } else if (!named(entry.reason) || !named(entry.reviewed_by)) {
        malformed(`entry ${i} has no reason or no reviewer`, name);
      } else if (listed.has(key)) {
        malformed(`duplicate entry ${i}`, name);
      } else {
        listed.set(key, name);
      }
    }
  } else {
    malformed("expected an object with an entries array");
  }

  return { listed, failures };
}

export const SAME_TENANT_KEY_EXCEPTIONS_PATH =
  "docs/security/same-tenant-key-exceptions.json";

const mapsTenant = ([child, parent]) =>
  child === "tenant_id" && parent === "tenant_id";

function classifyTenantReferences(references = []) {
  const hasTenant = references.map((ref) => ref.pairs.some(mapsTenant));

  const scoped = references.map(
    (ref, i) => hasTenant[i] && ref.convalidated === true,
  );

  return references.map((ref, i) => ({
    ...ref,
    hasTenant: hasTenant[i],
    validated: ref.convalidated === true,
    scoped: scoped[i],
    covered:
      !hasTenant[i] &&
      ref.pairs.length > 0 &&
      references.some(
        (other, j) =>
          scoped[j] &&
          other.table === ref.table &&
          other.parent === ref.parent &&
          ref.pairs.every(([child, parent]) =>
            other.pairs.some(([c, p]) => c === child && p === parent),
          ),
      ),
  }));
}

function sameTenantKeyCounts(references) {
  const classified = classifyTenantReferences(references);
  const scoped = classified.filter((r) => r.scoped).length;
  const covered = classified.filter((r) => r.covered).length;

  return { scoped, covered, excepted: classified.length - scoped - covered };
}

export function evaluateSameTenantKeys(snapshot, list) {
  const failures = [];
  const file = SAME_TENANT_KEY_EXCEPTIONS_PATH;
  const fail = (code, table, detail) => failures.push({ code, table, detail });

  const invalid = (table, detail) =>
    fail("SAME_TENANT_KEY_EXCEPTION_INVALID", table, detail);

  const listed = new Map();
  const reasons = list?.reasons;

  if (
    list instanceof Error ||
    !Array.isArray(list?.entries) ||
    !reasons ||
    typeof reasons !== "object" ||
    Array.isArray(reasons)
  ) {
    invalid(
      file,
      list instanceof Error
        ? list.message
        : `${file} needs a reasons map and an entries list`,
    );
  } else {
    const used = new Set();
    const fields = ["child", "constraint", "column", "parent", "reason"];
    list.entries.forEach((entry, i) => {
      if (!fields.every((k) => typeof entry?.[k] === "string" && entry[k])) {
        return invalid(file, `entry ${i} needs ${fields.join(", ")}`);
      }

      const key = `${entry.child}|${entry.constraint}`;

      if (!Object.hasOwn(reasons, entry.reason)) {
        return invalid(
          entry.child,
          `entry ${i} (${entry.constraint}) names no family in reasons: ${entry.reason}`,
        );
      }

      if (listed.has(key)) {
        return invalid(
          entry.child,
          `entry ${i} lists ${entry.constraint} twice`,
        );
      }

      used.add(entry.reason);
      listed.set(key, entry);
    });

    for (const [family, text] of Object.entries(reasons)) {
      if (typeof text !== "string" || !text.trim()) {
        invalid(file, `family ${family} has no reason`);
      } else if (!used.has(family)) {
        invalid(file, `family ${family} names no entry: remove it`);
      }
    }
  }

  const matched = new Set();

  for (const ref of classifyTenantReferences(snapshot.tenant_references)) {
    if (ref.scoped || ref.covered) {
      continue;
    }

    if (ref.hasTenant && !ref.validated) {
      fail(
        "SAME_TENANT_KEY_UNVALIDATED",
        ref.table,
        `${ref.constraint} (${ref.columns.join(", ")}) references ${ref.parent} with tenant_id on both sides but is NOT VALID (convalidated = false): run ALTER TABLE ${ref.table} VALIDATE CONSTRAINT ${ref.constraint}`,
      );
      continue;
    }

    const key = `${ref.table}|${ref.constraint}`;
    const entry = listed.get(key);
    const columns = ref.columns.join(",");

    if (entry && entry.column === columns && entry.parent === ref.parent) {
      matched.add(key);
      continue;
    }

    fail(
      "SAME_TENANT_KEY_UNSCOPED",
      ref.table,
      `${ref.constraint} (${ref.columns.join(", ")}) references ${ref.parent} without tenant_id on both sides: make it (tenant_id, ${ref.columns.join(", ")}) -> ${ref.parent}(tenant_id, id), or, for a reviewed reason, list it in ${file}`,
    );
  }

  for (const [key, entry] of listed) {
    if (!matched.has(key)) {
      fail(
        "SAME_TENANT_KEY_EXCEPTION_STALE",
        entry.child,
        `${entry.constraint} (${entry.column}) -> ${entry.parent} is gone, now carries tenant_id, is covered by a key that does, or no longer matches its entry: remove the entry from ${file}`,
      );
    }
  }

  for (const key of snapshot.set_null_keys ?? []) {
    const nulled = key.set_null_columns ?? key.columns.map((c) => c.name);

    const required = key.columns
      .filter((c) => c.not_null && nulled.includes(c.name))
      .map((c) => c.name);

    if (required.length) {
      fail(
        "SET_NULL_KEY_NULLS_REQUIRED",
        key.table,
        `${key.constraint} is ON DELETE SET NULL on (${key.columns.map((c) => c.name).join(", ")}) and would null NOT NULL ${required.join(", ")}, so deleting its parent fails: write ON DELETE SET NULL (<nullable columns>)`,
      );
    }
  }

  return failures;
}

function staleListingCode(t) {
  if (!t) {
    return "STALE_MISSING_TABLE";
  }

  if (!t.tenant) {
    return "STALE_NOT_TENANT";
  }

  return Number(t.policies) > 0 ? "STALE_HAS_POLICY" : null;
}

function tenantGuardEntryProblem(c, preMembership) {
  if (!c.definer) {
    return "is not SECURITY DEFINER";
  }

  if (c.owner !== COMMAND_OWNER) {
    return `is owned by ${c.owner}, not ${COMMAND_OWNER}`;
  }

  return preMembership.allowed.has(c.function) ? null : laneCheckProblem(c);
}

function grantFailure(g) {
  if (g.grantee === "PUBLIC") {
    return [
      "GRANT_TO_PUBLIC",
      "PUBLIC holds no table privilege in the checked schemas",
    ];
  }

  if (UNSAFE_TABLE_PRIVILEGES.includes(g.privilege)) {
    return ["GRANT_UNSAFE_PRIVILEGE", "no Data API role holds it"];
  }

  if (g.kind && !["r", "p"].includes(g.kind)) {
    return [
      "GRANT_ON_VIEW",
      "row security does not bind a view, materialized view or foreign table; reach it through a reviewed function",
    ];
  }

  return [
    "GRANT_WITHOUT_POLICY",
    "no row-security policy admits that role for that command",
  ];
}

export const callsApprovedCallerHelper = (body) =>
  callsApprovedCallerHelperWithStrip(body, stripComments);

export const evaluateDefinerCallerChecks = (definers, exceptions) =>
  evaluateDefinerCallerChecksWithStrip(definers, exceptions, stripComments);

export const storagePolicyExpressionScoped = (expr) =>
  storagePolicyExpressionScopedWithHelpers(expr, {
    stripParens,
    splitTopLevel,
  });

export const evaluateStoragePolicies = (everyPolicy) =>
  evaluateStoragePoliciesWithHelpers(everyPolicy, {
    effectivePredicates,
    stripParens,
    splitTopLevel,
  });

/**
 * Pure evaluator. `snapshot` is the parsed TENANT_RLS_CATALOG_SQL result;
 * `exceptions` is the parsed exception list, and `anonAllowlist` the parsed
 * anon allowlist, each an Error when it could not be read. Returns
 * { ok, failures: [{ code, table | function, detail }], counts }.
 */
export function evaluateTenantRlsCatalog(
  snapshot,
  exceptions,
  anonAllowlist,
  policyExceptionList,
  preMembershipList,
  serviceRoleExceptions,
  keptReadList,
  ownMinistryList,
  sessionClaimReview,
  authenticatedDefiners,
  appliedThrough,
  definerCallerExceptions,
) {
  const anonList =
    anonAllowlist === undefined ? { entries: [] } : anonAllowlist;

  const policyExceptionEntries =
    policyExceptionList === undefined ? { entries: [] } : policyExceptionList;

  const serviceRoleList =
    serviceRoleExceptions === undefined
      ? SERVICE_ROLE_EXCEPTIONS
      : serviceRoleExceptions;

  const keptReads = keptReadList === undefined ? KEPT_READS : keptReadList;

  const emptyDefinerPath = catalogRuleHolds(
    "DEFINER_SEARCH_PATH_EMPTY",
    appliedThrough,
  );

  const sameTenantKeys =
    catalogRuleHolds("SAME_TENANT_KEYS", appliedThrough) &&
    Array.isArray(snapshot.tenant_references);

  const definerCallerCheck =
    catalogRuleHolds("DEFINER_CALLER_CHECK", appliedThrough) &&
    definerCallerExceptions !== undefined &&
    Array.isArray(snapshot.callable_definers);

  const storagePolicyCheck =
    catalogRuleHolds("STORAGE_POLICY_TENANT_SCOPE", appliedThrough) &&
    Array.isArray(snapshot.every_policy);

  const directReads =
    catalogRuleHolds("DIRECT_READS", appliedThrough) &&
    Array.isArray(snapshot.locked_read_columns);

  const allSchemas = catalogRuleHolds("TENANT_SCHEMAS", appliedThrough);
  const { listed, failures, usable } = readExceptions(exceptions, allSchemas);
  const fail = (code, table, detail) => failures.push({ code, table, detail });

  const failFn = (code, fn, detail) =>
    failures.push({ code, function: fn, detail });

  const tables = new Map();

  const bySchema = Object.fromEntries(
    (allSchemas ? TENANT_RLS_SCHEMAS : ["public"]).map((name) => [name, 0]),
  );

  for (const row of snapshot.tables) {
    const schema = row.schema ?? "public";

    if (!allSchemas && schema !== "public") {
      continue;
    }

    const name = schema === "public" ? row.table : `${schema}.${row.table}`;

    if (!TENANT_RLS_SCHEMAS.includes(schema)) {
      if (row.tenant && !OTHER_SCHEMAS.has(schema)) {
        fail(
          "TENANT_SCHEMA_UNLISTED",
          name,
          "classify the schema before adding a tenant table",
        );
      }

      continue;
    }

    if (row.table.includes(".")) {
      fail(
        "TABLE_NAME_AMBIGUOUS",
        name,
        "a table name must not contain the schema separator",
      );
      continue;
    }

    tables.set(name, { ...row, table: name });

    if (row.tenant) {
      bySchema[schema] += 1;
    }
  }

  const missingKeys = new Set(
    (snapshot.tenant_keys ?? [])
      .filter((item) => !item.keyed)
      .map((item) => item.table),
  );

  for (const name of missingKeys) {
    if (!keyExceptions.tables.includes(name)) {
      fail(
        "TENANT_KEY_MISSING",
        name,
        "tenant_id has no validated foreign key to public.tenants(id)",
      );
    }
  }

  if (allSchemas && snapshot.cms !== undefined) {
    failures.push(...evaluateCmsCatalog(snapshot.cms));
  }

  if (snapshot.payload_installed) {
    for (const name of keyExceptions.tables) {
      if (!missingKeys.has(name)) {
        fail(
          "TENANT_KEY_STALE_EXCEPTION",
          name,
          "remove the obsolete CMS tenant-key exception",
        );
      }
    }
  }

  if (sameTenantKeys) {
    failures.push(...evaluateSameTenantKeys(snapshot, sameTenantKeyExceptions));
  }

  if (definerCallerCheck) {
    failures.push(
      ...evaluateDefinerCallerChecks(
        snapshot.callable_definers,
        definerCallerExceptions,
      ),
    );
  }

  if (storagePolicyCheck) {
    failures.push(...evaluateStoragePolicies(snapshot.every_policy));
  }

  for (const exposure of snapshot.receipt_reissue_exposures ?? []) {
    fail("RECEIPT_REISSUE_EXPOSED", exposure.table, exposure.grantee);
  }

  for (const edge of snapshot.tenant_update_violations ?? []) {
    fail(
      "TENANT_UPDATE_ACTION",
      edge.table,
      `${edge.constraint} must restrict tenant updates or use NO ACTION`,
    );
  }

  for (const edge of snapshot.tenant_delete_violations ?? []) {
    fail(
      "TENANT_DELETE_ACTION",
      edge.table,
      `${edge.constraint} must restrict tenant deletion`,
    );
  }

  const retiredKnown = new Set(RETIRED_RLS_EXCEPTIONS.map((e) => e.table));

  const retiredOpen = new Set(
    (snapshot.retired_rls_exceptions_open ?? []).filter((name) =>
      retiredKnown.has(name),
    ),
  );

  const tenant = [...tables.values()].filter((t) => t.tenant);

  for (const t of tenant) {
    if (!t.rls) {
      fail("RLS_DISABLED", t.table, "row level security is not enabled");
    }

    if (!t.force) {
      fail("FORCE_MISSING", t.table, "row level security is not forced");
    }

    if (
      Number(t.policies) === 0 &&
      usable &&
      !listed.has(t.table) &&
      !retiredOpen.has(t.table)
    ) {
      fail(
        "NO_POLICY_UNLISTED",
        t.table,
        `no policy and not listed in ${TENANT_RLS_EXCEPTIONS_PATH}`,
      );
    }

    if (!t.owner_bypass) {
      fail(
        "OWNER_NO_BYPASS",
        t.table,
        `owner ${t.owner} has neither rolsuper nor rolbypassrls`,
      );
    }
  }

  let stale = 0;

  for (const table of listed) {
    const t = tables.get(table);

    const code = staleListingCode(t);

    if (!code) {
      continue;
    }

    stale += 1;
    fail(
      code,
      table,
      `stale exception: remove it from ${TENANT_RLS_EXCEPTIONS_PATH}`,
    );
  }

  const anon = readAnonAllowlist(anonList);
  failures.push(...anon.failures);
  const definers = new Map(snapshot.definers.map((d) => [d.function, d]));

  for (const d of snapshot.definers) {
    const guardInItsSchema =
      d.owner === COMMAND_OWNER && d.schema === COMMAND_OWNER;

    if (!d.owner_bypass && !guardInItsSchema) {
      failFn(
        "DEFINER_OWNER_NO_BYPASS",
        d.function,
        `SECURITY DEFINER owner ${d.owner} has neither rolsuper nor rolbypassrls`,
      );
    }

    if (d.schema === "platform" && d.owner !== PLATFORM_OWNER) {
      failFn(
        "PLATFORM_DEFINER_OWNER",
        d.function,
        `a SECURITY DEFINER function in platform is owned by ${PLATFORM_OWNER}, not ${d.owner} (plan 7.2)`,
      );
    }

    const pathProblem = emptyDefinerPath
      ? definerSearchPathProblem(d.search_path)
      : searchPathProblem(d.schema, d.search_path);

    if (pathProblem === "unset") {
      failFn(
        "DEFINER_SEARCH_PATH_UNSET",
        d.function,
        "SECURITY DEFINER function has no fixed search_path (SET search_path = '')",
      );
    } else if (pathProblem) {
      failFn(
        "DEFINER_SEARCH_PATH_UNSAFE",
        d.function,
        `search_path ${pathProblem}: use SET search_path = ''${emptyDefinerPath ? "" : " (required in tenant_guard and platform)"}`,
      );
    }

    if (d.public_execute) {
      failFn(
        "DEFINER_PUBLIC_EXECUTE",
        d.function,
        "PUBLIC may execute a SECURITY DEFINER function: revoke it by name",
      );
    }

    if (d.anon_execute && !anon.allowed.has(d.function)) {
      failFn(
        "DEFINER_ANON_EXECUTE",
        d.function,
        `anon may execute a SECURITY DEFINER function not listed in ${ANON_DEFINER_ALLOWLIST_PATH}`,
      );
    }
  }

  for (const fn of anon.allowed) {
    const d = definers.get(fn);

    if (!d) {
      failFn(
        "ANON_ALLOWLIST_STALE",
        fn,
        `no SECURITY DEFINER function with this signature: remove it from ${ANON_DEFINER_ALLOWLIST_PATH}`,
      );
      continue;
    }

    if (d.volatility === "v" || d.search_path !== '""') {
      failFn(
        "ANON_ALLOWLISTED_UNSAFE",
        fn,
        "an anon-executable read function must be STABLE or IMMUTABLE with SET search_path = ''",
      );
    }
  }

  const commands = (snapshot.commands ?? []).filter((c) => {
    if (COMMAND_SCHEMAS.includes(c.schema)) {
      return true;
    }

    failFn(
      "GUARD_OWNED_OUTSIDE_SCHEMA",
      c.function,
      `${COMMAND_OWNER} owns functions in the ${COMMAND_OWNER} schema only`,
    );

    return false;
  });

  const preMembership =
    preMembershipList === undefined
      ? preMembershipExceptions(commands)
      : preMembershipExceptions(commands, preMembershipList);

  failures.push(...preMembership.failures);

  const ownMinistry = ownMinistryExceptions(
    commands,
    ownMinistryList?.entries,
    ownMinistryList?.reviewed,
    (c) => ownMinistryEntry(c, entryStatement(c.body), outerBlockHasHandler),
    ownMinistryList === undefined
      ? reviewedOwnMinistryHelpers
      : (ownMinistryList.helpers ?? {}),
  );

  failures.push(
    ...ownMinistry.failures,
    ...eveOperatorOpeningExceptions(commands, undefined, stripComments)
      .failures,
    ...donorStopOpeningExceptions(commands, undefined, stripComments).failures,
    ...agentOpeningExceptions(
      {
        commands,
        wrappers: snapshot.wrappers ?? [],
        tokenReaders: snapshot.agent_token_readers ?? [],
        tokenRelations: snapshot.agent_token_relations ?? [],
      },
      { stripComments, entryStatement, outerBlockHasHandler },
    ).failures,
  );

  for (const c of commands) {
    if (c.public_execute || c.anon) {
      failFn(
        "COMMAND_PUBLIC_EXECUTE",
        c.function,
        `PUBLIC or anon may execute a function in the ${c.schema} schema`,
      );
    }

    if (c.authenticated && c.service_role) {
      failFn(
        "COMMAND_LANE_MIXED",
        c.function,
        "both authenticated (human lane) and service_role (worker lane) may execute it",
      );
    }

    if (namesAuthSchema(c.body)) {
      failFn(
        "COMMAND_READS_AUTH",
        c.function,
        `a function in the ${c.schema} schema names the auth schema, which the guard cannot be granted on Supabase's own image; read the caller with tenant_guard.caller_id() and the claims with tenant_guard.request_claims()`,
      );
    }

    if (
      c.schema === "tenant_guard" &&
      c.service_role &&
      !c.authenticated &&
      (!c.definer ||
        c.owner !== COMMAND_OWNER ||
        !protectedEntry(
          c,
          entryStatement(c.body),
          outerBlockHasHandler,
          commands,
        ))
    ) {
      failFn(
        "COMMAND_HELPER_EXPOSED",
        c.function,
        "Service EXECUTE requires a guard-owned definer that enters its tenant before any other work",
      );
    }

    if (!c.authenticated) {
      continue;
    }

    if (c.schema === "tenant_guard") {
      const problem = tenantGuardEntryProblem(c, preMembership);

      if (problem) {
        failFn(
          "COMMAND_HUMAN_NO_PREAMBLE",
          c.function,
          `a tenant_guard function authenticated may execute is a SECURITY DEFINER owned by ${COMMAND_OWNER} whose first statement calls ${COMMAND_PREAMBLES.tenant_guard}...); this one ${problem}`,
        );
      } else if (
        !c.service_role &&
        !preMembership.allowed.has(c.function) &&
        !ownMinistry.allowed.has(c.function) &&
        !isAssignmentReader(c) &&
        !protectedEntry(
          c,
          entryStatement(c.body),
          outerBlockHasHandler,
          commands,
        )
      ) {
        failFn(
          "COMMAND_CAPABILITY",
          c.function,
          "Open with a tenant argument and one literal code-registry capability; no declaration initializer may run first",
        );
      }
    } else {
      const problem = c.definer
        ? laneCheckProblem(c)
        : "is not SECURITY DEFINER";

      if (problem) {
        failFn(
          "PLATFORM_COMMAND_NO_OPERATOR_CHECK",
          c.function,
          `a platform function authenticated may execute is a SECURITY DEFINER whose DECLARE section initialises a variable from ${COMMAND_PREAMBLES.platform}); this one ${problem}`,
        );
      }
    }
  }

  // A target a signed-in user may reach through a wrapper: every function of
  // that name in its command schema is executable by authenticated. Every
  // signed-in command, a platform command as much as a tenant_guard one, is a
  // human target: a wrapper that calls one grants nothing to service_role.
  const signedInTargets = new Map();
  const humanTargets = new Set();

  for (const c of commands) {
    const key = c.function.slice(0, c.function.indexOf("(")).toLowerCase();

    if (c.authenticated) {
      humanTargets.add(key);
    }

    signedInTargets.set(
      key,
      (signedInTargets.get(key) ?? true) && Boolean(c.authenticated),
    );
  }

  let wrappers = 0;

  for (const w of snapshot.wrappers ?? []) {
    // On the search path, a command schema lets the body call into it
    // unqualified, where no rule below would see the call.
    const onPath = searchPathSchemas(w.search_path).filter((schema) =>
      COMMAND_SCHEMAS.includes(schema),
    );

    if (onPath.length) {
      failFn(
        "COMMAND_SCHEMA_ON_SEARCH_PATH",
        w.function,
        `its search path names ${onPath.join(", ")}: a function outside the command schemas calls into them by qualified name only, with SET search_path = ''`,
      );
    }

    // A function whose text, comments removed, names a command schema is held
    // to the wrapper rules even when no call in it parses (dynamic SQL that
    // builds the call, a regproc): only the grant rule needs the targets.
    if (!namesCommandSchema(w.body)) {
      continue;
    }

    const targets = callsIntoCommandSchemas(w.body);

    if (targets.length) {
      wrappers += 1;
    }

    const calls = targets.length
      ? `it calls ${targets.join(", ")}`
      : "it names a command schema in a call no scanner reads";

    if (w.definer) {
      failFn(
        "WRAPPER_DEFINER",
        w.function,
        `${calls}: a function outside the command schemas that calls into them is SECURITY INVOKER`,
      );
    }

    if (searchPathProblem(w.schema, w.search_path)) {
      failFn(
        "WRAPPER_SEARCH_PATH",
        w.function,
        `${calls}: set a fixed search path that does not name "$user" (SET search_path = '')`,
      );
    }

    if (w.public_execute || w.anon) {
      failFn(
        "WRAPPER_PUBLIC_EXECUTE",
        w.function,
        `${calls}: PUBLIC or anon may execute it`,
      );
    }

    const workers = targets.filter((t) => signedInTargets.get(t) !== true);

    if (w.service_role && targets.some((target) => humanTargets.has(target))) {
      failFn(
        "WRAPPER_GRANTS_HUMAN",
        w.function,
        "A wrapper calling a human entry point grants no EXECUTE to service_role",
      );
    }

    if (w.authenticated && workers.length) {
      failFn(
        "WRAPPER_GRANTS_WORKER",
        w.function,
        `authenticated may execute it, but ${workers.join(", ")} is not a human entry point or a platform command`,
      );
    }

    const guardWorkers = workers.filter((target) =>
      target.startsWith(`${COMMAND_OWNER}.`),
    );

    if (w.service_role && guardWorkers.length) {
      if (
        workerWrapperPassesTenantArg(
          w.function,
          w.body,
          stripComments,
          w.language,
        )
      ) {
        failFn(
          "WORKER_WRAPPER_TENANT_ARGUMENT",
          w.function,
          "A service_role wrapper calling a tenant_guard worker entry point takes no tenant authority from a parameter (p_expected_tenant_id may only filter the stored tenant_id by equality) and passes, as the tenant, only a value it read from a stored row in one whole statement of one schema-qualified relation (SELECT <qualifier>.<column> INTO <variable> FROM <schema>.<relation> [[AS] <alias>] WHERE <predicate> [row lock], where the qualifier is the relation's alias, or its name when it has none, or that SELECT as a scalar subquery; no JOIN, comma source, set operation, subquery, ORDER BY or LIMIT), or from one reviewed lookup of WORKER_WRAPPER_ANCHOR_LOOKUPS called with one of its own non-tenant parameters (SELECT <alias>.<column> INTO <variable> FROM <schema>.<lookup>(<parameter>) [[AS] <alias>] [WHERE <predicate>]); anything the gate cannot verify fails",
        );
      }

      for (const lookup of WORKER_WRAPPER_ANCHOR_LOOKUPS) {
        const called = workerWrapperCallsLookup(w.body, stripComments, lookup);

        if (
          called &&
          !anon.allowed.has(WORKER_WRAPPER_ANCHOR_SIGNATURES[lookup])
        ) {
          failFn(
            "WORKER_WRAPPER_ANCHOR_LOOKUP_UNREVIEWED",
            w.function,
            `${lookup} anchors a wrapper's tenant only while ${ANON_DEFINER_ALLOWLIST_PATH} lists it, where the gate holds it to a STABLE SECURITY DEFINER with an empty search path (ruling W8-R41)`,
          );
        }

        const overloads = (snapshot.anchor_functions ?? [])
          .filter(
            (f) =>
              f.name === lookup &&
              f.function !== WORKER_WRAPPER_ANCHOR_SIGNATURES[lookup],
          )
          .map((f) => f.function);

        if (called && overloads.length > 0) {
          failFn(
            "WORKER_WRAPPER_ANCHOR_LOOKUP_OVERLOADED",
            w.function,
            `${lookup} anchors a wrapper's tenant only while ${WORKER_WRAPPER_ANCHOR_SIGNATURES[lookup]} is the one function of that name; another overload could take the call: ${overloads.join(", ")} (issue 2857 item 58)`,
          );
        }
      }

      if (
        workerWrapperHasWrite(w.body, stripComments, w.language, w.search_path)
      ) {
        failFn(
          "WORKER_WRAPPER_WRITES",
          w.function,
          "A service_role wrapper calling a tenant_guard worker entry point only reads and forwards: no write, dynamic SQL, transaction or session statement, and no call to a function other than a tenant_guard entry point, a pg_catalog-qualified read-only built-in, or one called unqualified under SET search_path = ''",
        );
      }
    }
  }

  for (const g of snapshot.grants ?? []) {
    if (!allSchemas && g.relation.includes(".")) {
      continue;
    }

    const [code, why] = grantFailure(g);

    const on = g.column ? ` on column ${g.column}` : "";
    fail(code, g.relation, `${g.grantee} holds ${g.privilege}${on}: ${why}`);
  }

  const serviceRole = readServiceRoleExceptions(serviceRoleList);
  failures.push(...serviceRole.failures);
  const excepted = new Set();
  const REVIEW = `revoke it, or name it with its reason and reviewer in SERVICE_ROLE_EXCEPTIONS (${CATALOG_GATE_PATH})`;

  for (const g of snapshot.service_role_grants ?? []) {
    const key = serviceRoleKey(g);

    if (serviceRole.listed.has(key)) {
      excepted.add(key);
      continue;
    }

    const on = g.column ? ` on column ${g.column}` : "";
    fail(
      "SERVICE_ROLE_UNSAFE_PRIVILEGE",
      g.relation,
      `service_role holds ${g.privilege}${on}: the service key holds no TRUNCATE, REFERENCES, TRIGGER or MAINTAIN in public (issue 2841, amending D-111); ${REVIEW}`,
    );
  }

  for (const schema of snapshot.service_role_schemas ?? []) {
    const key = `schema ${schema}`;

    if (serviceRole.listed.has(key)) {
      excepted.add(key);
      continue;
    }

    fail(
      "SERVICE_ROLE_SCHEMA_CREATE",
      schema,
      `service_role holds CREATE on schema ${schema}: the service key creates nothing in a schema of the chain (issue 2841, amending D-111); ${REVIEW}`,
    );
  }

  for (const [key, name] of serviceRole.listed) {
    if (!excepted.has(key)) {
      fail(
        "SERVICE_ROLE_EXCEPTION_STALE",
        name,
        `stale exception: service_role no longer holds what ${key} names; remove it from SERVICE_ROLE_EXCEPTIONS (${CATALOG_GATE_PATH})`,
      );
    }
  }

  // AL-2675 (WP2b, second release; plan 12, WP2 exit): the tenant condition
  // on every signed-in policy of a tenant table, each lookup once for a
  // statement, no policy and no tenant helper that reads the token claim, and
  // no tenant table in the Realtime publication (plan 5.2).
  const policyExceptions = readPolicyExceptions(
    policyExceptionEntries,
    allSchemas,
  );

  failures.push(...policyExceptions.failures);

  const isParentScoped = (name) =>
    PARENT_SCOPED_TABLES.includes(name) ||
    (tables.get(name)?.tenant === false &&
      tables.get(name)?.parent_scoped === true);

  const cleanBodies = new Map(
    (snapshot.policy_functions ?? []).map((f) => [
      f.function,
      stripComments(String(f.body ?? "")),
    ]),
  );

  const maskedBodies = new Map(
    (snapshot.policy_functions ?? []).map((f) => [
      f.function,
      stripComments(String(f.body ?? ""), { blankStrings: true }),
    ]),
  );

  const policyFnLabels = new Map(
    (snapshot.policy_functions ?? []).map((f) => [
      f.function,
      typeof f.signature === "string" && f.signature ? f.signature : f.function,
    ]),
  );

  const policyFnLabel = (fn) => policyFnLabels.get(fn) ?? fn;

  const policyFnSearchPaths = new Map(
    (snapshot.policy_functions ?? []).map((f) => [
      f.function,
      "search_path" in f ? f.search_path : undefined,
    ]),
  );

  const escapeRegex = (value) =>
    value.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const parsePolicyFnRef = (fn) => {
    const match =
      /^(?:"((?:[^"]|"")*)"|([^."(]+))\.(?:"((?:[^"]|"")*)"|([^"(]+))\s*\(/.exec(
        String(fn ?? "").trim(),
      );

    if (!match) {
      return null;
    }

    const schema =
      match[1] === undefined
        ? match[2].trim().toLowerCase()
        : match[1].replaceAll('""', '"');

    const name =
      match[3] === undefined
        ? match[4].trim().toLowerCase()
        : match[3].replaceAll('""', '"');

    return { fn, schema, name };
  };

  const policyFnsBySchemaAndName = new Map();
  const calleeMatchers = [];

  for (const f of snapshot.policy_functions ?? []) {
    const parsed = parsePolicyFnRef(f.signature ?? f.function);

    const schema =
      typeof f.schema === "string" && f.schema ? f.schema : parsed?.schema;

    const name = typeof f.name === "string" && f.name ? f.name : parsed?.name;

    if (!schema || !name) {
      continue;
    }

    let byName = policyFnsBySchemaAndName.get(schema);

    if (!byName) {
      byName = new Map();
      policyFnsBySchemaAndName.set(schema, byName);
    }

    const bucket = byName.get(name) ?? [];
    bucket.push(f.function);
    byName.set(name, bucket);
    calleeMatchers.push({
      fn: f.function,
      re: new RegExp(
        `(?:^|[^a-z0-9_$."])"?${escapeRegex(schema.replaceAll('"', '""'))}"?\\s*\\.\\s*"?${escapeRegex(name.replaceAll('"', '""'))}"?\\s*\\(`,
        "i",
      ),
    });
  }

  const POLICY_SQL_BUILTINS = new Set([
    "all",
    "and",
    "any",
    "array",
    "array_agg",
    "array_length",
    "as",
    "avg",
    "between",
    "bigint",
    "bit",
    "bool",
    "bool_and",
    "bool_or",
    "boolean",
    "btrim",
    "bytea",
    "cardinality",
    "case",
    "cast",
    "char",
    "char_length",
    "character",
    "check",
    "clock_timestamp",
    "coalesce",
    "concat",
    "concat_ws",
    "count",
    "current_schema",
    "current_schemas",
    "current_setting",
    "current_user",
    "date",
    "decimal",
    "distinct",
    "else",
    "elsif",
    "exists",
    "extract",
    "filter",
    "format",
    "from",
    "gen_random_uuid",
    "greatest",
    "group",
    "hashtext",
    "hashtextextended",
    "having",
    "if",
    "ilike",
    "in",
    "int",
    "int2",
    "int4",
    "int8",
    "integer",
    "interval",
    "into",
    "is",
    "json",
    "jsonb",
    "jsonb_build_object",
    "jsonb_extract_path",
    "jsonb_extract_path_text",
    "lateral",
    "least",
    "left",
    "length",
    "like",
    "lower",
    "ltrim",
    "max",
    "md5",
    "min",
    "not",
    "now",
    "nullif",
    "numeric",
    "octet_length",
    "on",
    "or",
    "order",
    "over",
    "overlay",
    "partition",
    "perform",
    "pg_has_role",
    "pg_input_is_valid",
    "pg_typeof",
    "position",
    "raise",
    "regexp_match",
    "regexp_matches",
    "regexp_replace",
    "replace",
    "return",
    "returning",
    "right",
    "row",
    "rtrim",
    "select",
    "session_user",
    "set",
    "similar",
    "smallint",
    "some",
    "split_part",
    "statement_timestamp",
    "string_to_array",
    "substr",
    "substring",
    "sum",
    "table",
    "text",
    "then",
    "time",
    "timestamp",
    "timestamptz",
    "to_jsonb",
    "transaction_timestamp",
    "treat",
    "trim",
    "unnest",
    "upper",
    "using",
    "uuid",
    "values",
    "varchar",
    "varying",
    "when",
    "where",
    "while",
    "with",
    "within",
    "zone",
  ]);

  const parseSearchPathSchemas = (sp) => {
    if (sp === null || sp === undefined) {
      return { schemas: null, dynamic: true };
    }

    const schemas = [];

    for (const match of String(sp).matchAll(/"((?:[^"]|"")*)"|([^,\s"]+)/g)) {
      const item =
        match[1] === undefined
          ? match[2].toLowerCase()
          : match[1].replaceAll('""', '"');

      if (item) {
        schemas.push(item);
      }
    }

    const dynamic = schemas.some((p) => {
      const low = p.toLowerCase();

      return low === "$user" || low === "pg_temp";
    });

    return { schemas, dynamic };
  };

  const extractUnqualifiedCalls = (clean) => {
    const calls = new Set();
    const re = /(?:"((?:[^"]|"")*)"|([a-z_][a-z0-9_$]*))\s*\(/gi;
    let m;

    while ((m = re.exec(clean)) !== null) {
      const name =
        m[1] === undefined
          ? (m[2] ?? "").toLowerCase()
          : m[1].replaceAll('""', '"');

      if (!name || POLICY_SQL_BUILTINS.has(name.toLowerCase())) {
        continue;
      }

      const before = clean.slice(0, m.index).trimEnd();

      if (
        before.endsWith(".") ||
        before.endsWith("::") ||
        before.endsWith(")") ||
        /(?:^|[^a-z0-9_$."])as$/i.test(before)
      ) {
        continue;
      }

      const close = closingParenthesis(clean, m.index + m[0].length - 1);

      if (
        close >= 0 &&
        /(?:(?:^|[^a-z0-9_$."])with(?:\s+recursive)?|\)\s*,)$/i.test(before) &&
        /^\s+as\s+(?:(?:not\s+)?materialized\s+)?\(/i.test(
          clean.slice(close + 1),
        )
      ) {
        continue;
      }

      calls.add(name);
    }

    return [...calls];
  };

  const reachDetailsFrom = (direct) => {
    const visited = new Set();
    const unresolved = [];
    const queue = [...(direct ?? [])];

    while (queue.length) {
      const fn = queue.shift();

      if (visited.has(fn)) {
        continue;
      }

      visited.add(fn);
      const body = cleanBodies.get(fn);

      if (!body) {
        continue;
      }

      for (const { fn: callee, re } of calleeMatchers) {
        if (!visited.has(callee) && re.test(body)) {
          queue.push(callee);
        }
      }

      const sp = policyFnSearchPaths.get(fn);
      const parsedSp = parseSearchPathSchemas(sp);

      if (parsedSp.schemas !== null && parsedSp.schemas.length === 0) {
        continue;
      }

      const unqual = extractUnqualifiedCalls(maskedBodies.get(fn) ?? body);

      for (const call of unqual) {
        if (parsedSp.schemas === null || parsedSp.dynamic) {
          unresolved.push({ fn, call });
          continue;
        }

        let matched = false;

        for (const schema of parsedSp.schemas) {
          if (schema === "pg_catalog") {
            continue;
          }

          const targets = policyFnsBySchemaAndName.get(schema)?.get(call);

          if (targets?.length) {
            matched = true;

            for (const target of targets) {
              if (!visited.has(target)) {
                queue.push(target);
              }
            }
          }
        }

        if (!matched) {
          unresolved.push({ fn, call });
        }
      }
    }

    return { reached: [...visited], unresolved };
  };

  const reachedFrom = (direct) => reachDetailsFrom(direct).reached;

  const everyList =
    snapshot.every_policy ??
    (snapshot.policies ?? []).map((p) => ({ ...p, schema: "public" }));

  const publicFunctions = new Map();

  for (const e of everyList) {
    if (e.schema !== "public") {
      continue;
    }

    const k = `${e.table}|${e.policy}`;
    const prev = publicFunctions.get(k) ?? [];
    publicFunctions.set(k, [...prev, ...(e.functions ?? [])]);
  }

  const staffReadThrough = (reached) =>
    reached.filter(
      (fn) =>
        fn.startsWith(`${STAFF_READ_HELPER}(`) ||
        policyFnLabel(fn).startsWith(`${STAFF_READ_HELPER}(`) ||
        STAFF_READ_CALL.test(cleanBodies.get(fn) ?? ""),
    );

  const keptReadSet = new Set(keptReads);
  const seenKeptReads = new Set();
  const seen = new Set();
  let tenantPolicies = 0;

  for (const p of snapshot.policies ?? []) {
    const inPublic = !p.table.includes(".");

    if (!allSchemas && !inPublic) {
      continue;
    }

    const key = `${p.table}|${p.policy}`;

    const exprs = [p.using, p.check].filter(
      (e) => e !== null && e !== undefined,
    );

    if (exprs.some(readsTokenClaim)) {
      fail(
        "POLICY_READS_TOKEN_CLAIM",
        p.table,
        `policy "${p.policy}" reads the token's claims; the request's tenant comes from authz.current_tenant_id()`,
      );
    }

    // Activation review Q7, as the coordinator widened it: no signed-in
    // write policy where no signed-in role holds the privilege its command
    // needs. Such a policy admits nothing today and would admit every role
    // it names the day a grant came back, unreviewed. It holds on every
    // table in public, a tenant table or not, listed or not. A FOR ALL policy
    // also governs reads and is held to the rules below instead.
    if (WRITE_COMMANDS.has(p.cmd) && p.granted === false) {
      fail(
        "WRITE_POLICY_WITHOUT_GRANT",
        p.table,
        `policy "${p.policy}" (${p.cmd}) stands where no signed-in role it names holds ${p.cmd}: drop the policy, or grant the privilege and review the policy with it`,
      );
    }

    // Council R3: a FOR ALL policy also writes; where no signed-in role holds
    // a write privilege only a plain deny may stand.
    if (p.cmd === "ALL" && p.writable === false && !isPlainDeny(p)) {
      fail(
        "WRITE_POLICY_WITHOUT_GRANT",
        p.table,
        `policy "${p.policy}" (ALL) is not a plain deny and no signed-in role it names holds INSERT, UPDATE or DELETE: make it a SELECT policy, or a deny`,
      );
    }

    // A listed exception is pinned to its text, command, roles and kind on
    // any table in public, a tenant table or not (the post tables have no
    // tenant column). On a table that reaches its tenant through a parent,
    // every signed-in policy is a pin (council R3).
    const listedEntry = policyExceptions.listed.get(key);
    const parentScoped = isParentScoped(p.table);

    if (p.cmd === "SELECT" && keptReadSet.has(key)) {
      seenKeptReads.add(key);
    }

    const keptReached = KEPT_READS.includes(key)
      ? staffReadThrough(reachedFrom(publicFunctions.get(key)))
      : [];

    if (
      KEPT_READS.includes(key) &&
      (exprs.some((e) => STAFF_READ_CALL.test(stripComments(e))) ||
        keptReached.length > 0)
    ) {
      const via = keptReached.length
        ? ` through ${keptReached.join(", ")}`
        : "";

      fail(
        "STAFF_READ_HELPER_ON_NARROWED_READ",
        p.table,
        OWN_ROW_READS.includes(key)
          ? `policy "${p.policy}" is an own-row read (OWN_ROW_READS in ${CATALOG_GATE_PATH}); it calls ${STAFF_READ_HELPER}()${via}, which a support grant will pass`
          : `policy "${p.policy}" narrows the staff it admits and keeps the staff check it narrows (STAFF_NARROWED_READS in ${CATALOG_GATE_PATH}); it calls ${STAFF_READ_HELPER}()${via}, which a support grant will pass`,
      );
    }

    if (!tables.get(p.table)?.tenant && !listedEntry && !parentScoped) {
      continue;
    }

    if (tables.get(p.table)?.tenant) {
      tenantPolicies += 1;
    }

    const lookups = (e) => {
      if (!inPublic) {
        return;
      }

      for (const call of perRowLookups(e)) {
        fail(
          "POLICY_LOOKUP_PER_ROW",
          p.table,
          `policy "${p.policy}" calls ${call} once for every row: write it as a whole sub-select, (SELECT authz.f(...)), with no column of the row`,
        );
      }
    };

    if (listedEntry) {
      seen.add(key);

      if (pinMatches(listedEntry, p)) {
        for (const e of exprs) {
          lookups(e);
        }
      } else {
        fail(
          "POLICY_EXCEPTION_CHANGED",
          p.table,
          `policy "${p.policy}" differs from its reviewed text, command, roles or kind in ${TENANT_POLICY_EXCEPTIONS_PATH}: review it again`,
        );
      }

      continue;
    }

    if (parentScoped) {
      fail(
        "PARENT_SCOPED_POLICY_NOT_PINNED",
        p.table,
        `policy "${p.policy}" (${p.cmd}) on a table that reaches its tenant through a parent is not a reviewed pin in ${TENANT_POLICY_EXCEPTIONS_PATH}; Postgres ORs it with the pinned one`,
      );
      continue;
    }

    if (
      p.cmd === "SELECT" &&
      !STAFF_NARROWED_READS.includes(key) &&
      exprs.some((e) => BARE_STAFF_CHECK.test(e))
    ) {
      fail(
        "STAFF_READ_ON_BARE_STAFF_CHECK",
        p.table,
        `policy "${p.policy}" admits staff through authz.assignment_is('staff'): a staff-wide read calls (SELECT ${STAFF_READ_HELPER}()); a read that narrows the staff it admits is named in STAFF_NARROWED_READS (${CATALOG_GATE_PATH}) after review`,
      );
    }

    // Council R2: the effective predicate of each command, with a missing
    // USING as true and a missing WITH CHECK as the USING.
    for (const e of effectivePredicates(p)) {
      if (stripParens(e) === "false") {
        continue;
      }

      if (!tenantBound(e)) {
        fail(
          "TENANT_CONDITION_MISSING",
          p.table,
          `policy "${p.policy}" (${p.cmd}) admits a row without ${TENANT_CONDITION}`,
        );
      }

      lookups(e);
    }
  }

  for (const key of keptReads ?? []) {
    if (!seenKeptReads.has(key)) {
      const [table, policy] = key.split("|");
      fail(
        "KEPT_READ_STALE",
        table,
        `no signed-in SELECT policy "${policy}" on this table: update STAFF_NARROWED_READS or OWN_ROW_READS in ${CATALOG_GATE_PATH}`,
      );
    }
  }

  const tenantKeyTables = new Set(
    (snapshot.tenant_keys ?? []).map((item) => item.table),
  );

  const coveredTable = (e) =>
    (e.schema === "public" && tables.has(e.table)) ||
    tenantKeyTables.has(`${e.schema}.${e.table}`);

  const guardOrIsolation = (e) =>
    (Array.isArray(e.roles) && e.roles.includes(COMMAND_OWNER)) ||
    /^tenant_guard_|isolation/i.test(e.policy ?? "");

  for (const e of everyList) {
    const where = e.schema === "public" ? e.table : `${e.schema}.${e.table}`;

    const text = [e.using, e.check]
      .filter((x) => x !== null && x !== undefined)
      .join("\n");

    if (
      coveredTable(e) &&
      guardOrIsolation(e) &&
      effectivePredicates(e).some((expr) => constantBoolean(expr) === true)
    ) {
      fail(
        "GUARD_POLICY_CONSTANT_TRUE",
        where,
        `policy "${e.policy}" (${e.cmd}) has a constant-true effective guard predicate: bind it to tenant_guard.current_tenant_id()`,
      );
    }

    const { reached, unresolved } = reachDetailsFrom(e.functions);
    const seenUnresolved = new Set();

    for (const u of unresolved) {
      const uKey = `${u.fn}|${u.call}`;

      if (seenUnresolved.has(uKey)) {
        continue;
      }

      seenUnresolved.add(uKey);
      fail(
        "POLICY_FUNCTION_UNRESOLVED_CALL",
        where,
        `policy "${e.policy}" (${e.cmd}) reaches ${policyFnLabel(u.fn)} which makes an unresolved unqualified call ${u.call}(): schema-qualify the call or fix search_path so the gate can follow it`,
      );
    }

    const through = reached.filter((fn) =>
      namesSuperAdmin(cleanBodies.get(fn) ?? ""),
    );

    if (namesSuperAdmin(text) || through.length) {
      fail(
        "POLICY_SUPER_ADMIN_BRANCH",
        where,
        `policy "${e.policy}" (${e.cmd}) names the super_admin role${through.length ? ` through ${through.map(policyFnLabel).join(", ")}` : ""}: no profile role grants a read; an operator reaches an organization's data only under a support grant (ADR-0228, plan 5.4)`,
      );
    }

    const writeThrough = e.cmd === "SELECT" ? [] : staffReadThrough(reached);

    if (
      e.cmd !== "SELECT" &&
      (STAFF_READ_CALL.test(stripComments(text)) || writeThrough.length > 0)
    ) {
      fail(
        "STAFF_READ_HELPER_IN_WRITE",
        where,
        `policy "${e.policy}" (${e.cmd}) writes and calls ${STAFF_READ_HELPER}()${writeThrough.length ? ` through ${writeThrough.map(policyFnLabel).join(", ")}` : ""}, which only reads may call: a support grant is read-only (plan 5.4)`,
      );
    }
  }

  for (const key of policyExceptions.listed.keys()) {
    if (!seen.has(key)) {
      const [table, policy] = key.split("|");
      fail(
        "POLICY_EXCEPTION_STALE",
        table,
        `no signed-in policy "${policy}" on this table: remove it from ${TENANT_POLICY_EXCEPTIONS_PATH}`,
      );
    }
  }

  if (snapshot.tenant_helpers) {
    // Council R12 (a): every entry by its signature, so an overload cannot
    // hide another; each helper reads no claim, and each function they call
    // reads the token's subject at most.
    const roots = snapshot.tenant_helpers.filter((h) => h.root !== false);

    for (const name of TENANT_HELPERS) {
      if (!roots.some((h) => h.function.startsWith(`authz.${name}(`))) {
        failFn(
          "TENANT_HELPER_MISSING",
          `authz.${name}`,
          "the request-tenant helper is missing",
        );
      }
    }

    const sessionReader = reviewedSessionReader(
      sessionClaimReview,
      snapshot.tenant_helpers,
      snapshot.session_reader_callers,
      failFn,
    );

    for (const h of snapshot.tenant_helpers) {
      const body = stripComments(h.body);
      let readsClaim;

      if (h === sessionReader) {
        readsClaim = readsTokenClaim(
          body.replaceAll(SESSION_ID_FROM_CLAIMS, " "),
        );
      } else if (h.root === false) {
        readsClaim = readsClaimBeyondSubject(body);
      } else {
        readsClaim = readsTokenClaim(body);
      }

      if (readsClaim) {
        failFn(
          "TENANT_HELPER_READS_CLAIM",
          h.function,
          h.root === false
            ? "a request-tenant helper calls this function, which reads the token beyond its subject"
            : "the request's tenant comes from the x-asym-tenant header and a live membership, never the token's claims",
        );
      }

      // Fixcheck F4: the gate follows schema-qualified calls only. With an
      // empty search path, a call a helper makes without a schema resolves in
      // pg_catalog alone, so nothing it reaches goes unread.
      if (h.root !== false && h.search_path !== '""') {
        failFn(
          "TENANT_HELPER_SEARCH_PATH",
          h.function,
          "a request-tenant helper sets an empty search path (SET search_path = ''), so a call without a schema cannot reach a function the gate does not read",
        );
      }

      if (
        h.root === false &&
        typeof h.search_path === "string" &&
        h.search_path !== '""'
      ) {
        failFn(
          "TENANT_HELPER_SEARCH_PATH",
          h.function,
          `a request-tenant helper reaches this function, which sets search_path ${h.search_path}: set none, or an empty one (SET search_path = '')`,
        );
      }
    }
  }

  if (snapshot.staff_session_reach) {
    failures.push(...staffSessionMarkingProblems(snapshot.staff_session_reach));
  }

  for (const t of snapshot.published ?? []) {
    if (tables.get(t)?.tenant || isParentScoped(t)) {
      fail(
        "TENANT_TABLE_PUBLISHED",
        t,
        tables.get(t)?.tenant
          ? "a tenant table is in a publication: a subscription would need a read policy that ignores the active tenant (plan 5.2)"
          : "a table that reaches its tenant through a parent is in a publication: a subscription would need a read policy that ignores the active tenant (plan 5.2; council R3)",
      );
    }
  }

  const postedTablesList = Array.isArray(snapshot.posted_tables)
    ? snapshot.posted_tables
    : POSTED_IMMUTABLE_TABLES.filter((name) => tables.has(name)).map(
        (name) => ({
          canonical: name,
          schema: "public",
          table: name,
          oid: null,
        }),
      );

  const postedTablesByCanonical = new Map();

  for (const pt of postedTablesList) {
    const list = postedTablesByCanonical.get(pt.canonical) ?? [];
    list.push(pt);
    postedTablesByCanonical.set(pt.canonical, list);
  }

  const expectedPostedTables = new Set(
    Array.isArray(snapshot.posted_immutability_expected)
      ? snapshot.posted_immutability_expected
      : POSTED_IMMUTABLE_TABLES.filter((name) => tables.has(name)),
  );

  for (const pt of postedTablesList) {
    if (POSTED_IMMUTABLE_TABLES.includes(pt.canonical)) {
      expectedPostedTables.add(pt.canonical);
    }
  }

  const postedTriggers = snapshot.posted_triggers ?? [];
  const pinnedBody = normalizePostedBody(POSTED_IMMUTABILITY_FUNCTION_BODY);

  const triggerFunctionOk = (tr) =>
    tr.function === POSTED_IMMUTABILITY_FUNCTION &&
    tr.function_owner === "postgres" &&
    tr.function_language === "plpgsql" &&
    tr.function_search_path === '""' &&
    normalizePostedBody(tr.function_body) === pinnedBody;

  const normalizedEvents = (tr) => {
    if (Array.isArray(tr.events)) {
      return [...tr.events].map((e) => String(e).toUpperCase()).sort();
    }

    const def = String(tr.definition ?? "");
    const out = [];

    if (/\bDELETE\b/i.test(def)) {
      out.push("DELETE");
    }

    if (/\bINSERT\b/i.test(def)) {
      out.push("INSERT");
    }

    if (/\bTRUNCATE\b/i.test(def)) {
      out.push("TRUNCATE");
    }

    if (/\bUPDATE\b/i.test(def)) {
      out.push("UPDATE");
    }

    return out.sort();
  };

  const triggerColumns = (tr) =>
    Array.isArray(tr.columns) ? tr.columns.map(String) : [];

  const triggerHasWhen = (tr) =>
    typeof tr.has_when === "boolean"
      ? tr.has_when
      : /\bWHEN\s*\(/i.test(String(tr.definition ?? ""));

  const triggerTiming = (tr) => {
    if (typeof tr.timing === "string") {
      return tr.timing.toUpperCase();
    }

    if (/\bBEFORE\b/i.test(String(tr.definition ?? ""))) {
      return "BEFORE";
    }

    return /\bINSTEAD\s+OF\b/i.test(String(tr.definition ?? ""))
      ? "INSTEAD OF"
      : "AFTER";
  };

  const triggerLevel = (tr) => {
    if (typeof tr.level === "string") {
      return tr.level.toUpperCase();
    }

    return /\bFOR\s+EACH\s+ROW\b/i.test(String(tr.definition ?? ""))
      ? "ROW"
      : "STATEMENT";
  };

  const triggerDeferrable = (tr) => Boolean(tr.deferrable);

  const isPinnedMutateTrigger = (tr) => {
    const ev = normalizedEvents(tr);

    return (
      triggerTiming(tr) === "BEFORE" &&
      triggerLevel(tr) === "ROW" &&
      ev.length === 2 &&
      ev[0] === "DELETE" &&
      ev[1] === "UPDATE" &&
      triggerColumns(tr).length === 0 &&
      !triggerHasWhen(tr) &&
      !triggerDeferrable(tr) &&
      !/\bUPDATE\s+OF\b/i.test(String(tr.definition ?? "")) &&
      !/\bWHEN\s*\(/i.test(String(tr.definition ?? ""))
    );
  };

  const isPinnedTruncateTrigger = (tr) => {
    const ev = normalizedEvents(tr);

    return (
      triggerTiming(tr) === "BEFORE" &&
      triggerLevel(tr) === "STATEMENT" &&
      ev.length === 1 &&
      ev[0] === "TRUNCATE" &&
      triggerColumns(tr).length === 0 &&
      !triggerHasWhen(tr) &&
      !triggerDeferrable(tr) &&
      !/\bWHEN\s*\(/i.test(String(tr.definition ?? ""))
    );
  };

  for (const name of POSTED_IMMUTABLE_TABLES) {
    if (!expectedPostedTables.has(name)) {
      continue;
    }

    const matchedEntries = postedTablesByCanonical.get(name) ?? [];

    for (const entry of matchedEntries) {
      if (entry.schema !== "public" || entry.table !== name) {
        fail(
          "POSTED_IMMUTABILITY_TABLE_MOVED",
          name,
          `posted immutable table ${name} was renamed or moved to ${entry.schema}.${entry.table}`,
        );
      }
    }

    const canonicalEntry = matchedEntries.find(
      (entry) => entry.schema === "public" && entry.table === name,
    );

    if (!canonicalEntry || !tables.has(name)) {
      fail(
        "POSTED_IMMUTABILITY_TABLE_MISSING",
        name,
        `posted immutable table public.${name} is missing`,
      );
      continue;
    }

    const list = postedTriggers.filter((t) =>
      canonicalEntry.oid !== null &&
      canonicalEntry.oid !== undefined &&
      t.table_oid !== null &&
      t.table_oid !== undefined
        ? t.table_oid === canonicalEntry.oid
        : t.table === name && (t.table_schema ?? "public") === "public",
    );

    const mutate =
      list.find((t) => t.trigger === `${name}_no_mutate`) ??
      list.find((t) => {
        const ev = normalizedEvents(t);

        return (
          (ev.includes("UPDATE") || ev.includes("DELETE")) &&
          !ev.includes("TRUNCATE")
        );
      });

    const trunc =
      list.find((t) => t.trigger === `${name}_no_truncate`) ??
      list.find((t) => normalizedEvents(t).includes("TRUNCATE"));

    if (!mutate || !trunc) {
      fail(
        "POSTED_IMMUTABILITY_TRIGGER_MISSING",
        name,
        "posted immutable table must have BEFORE UPDATE OR DELETE FOR EACH ROW and BEFORE TRUNCATE FOR EACH STATEMENT triggers enabled ALWAYS",
      );
      continue;
    }

    if (!isPinnedMutateTrigger(mutate) || !isPinnedTruncateTrigger(trunc)) {
      fail(
        "POSTED_IMMUTABILITY_TRIGGER_NARROWED",
        name,
        `posted immutable table triggers must match the exact pinned shape (BEFORE UPDATE OR DELETE FOR EACH ROW and BEFORE TRUNCATE FOR EACH STATEMENT, no column list, no WHEN clause, non-deferrable)`,
      );
    }

    if (mutate.enabled !== "A" || trunc.enabled !== "A") {
      fail(
        "POSTED_IMMUTABILITY_TRIGGER_NOT_ALWAYS",
        name,
        "posted immutable table triggers must have tgenabled = 'A' (ENABLE ALWAYS)",
      );
    }

    if (!triggerFunctionOk(mutate) || !triggerFunctionOk(trunc)) {
      fail(
        "POSTED_IMMUTABILITY_FUNCTION_CHANGED",
        name,
        `posted immutable table triggers must call ${POSTED_IMMUTABILITY_FUNCTION} owned by postgres with empty search_path and the pinned refusal body`,
      );
    }
  }

  for (const g of snapshot.posted_mutation_grants ?? []) {
    const on = g.column ? ` on column ${g.column}` : "";
    fail(
      "POSTED_MUTATION_GRANT",
      g.table,
      `${g.grantee} holds ${g.privilege}${on}: posted immutable tables grant no UPDATE, DELETE or TRUNCATE`,
    );
  }

  if (authenticatedDefiners !== undefined) {
    const failing = new Set(failures.map((f) => f.function));
    const unseen = new Set(authenticatedDefiners);
    const inventory = `AUTHENTICATED_DEFINERS (${CATALOG_GATE_PATH})`;

    for (const d of snapshot.definers) {
      if (
        !d.authenticated_execute ||
        COMMAND_SCHEMAS.includes(d.schema) ||
        anon.allowed.has(d.function) ||
        unseen.delete(d.function) ||
        failing.has(d.function)
      ) {
        continue;
      }

      failFn(
        "DEFINER_AUTHENTICATED_UNREVIEWED",
        d.function,
        `authenticated may execute a SECURITY DEFINER function outside the command schemas, which runs past row security with its owner's rights, and ${inventory} does not list it: make it a tenant_guard human entry point, or review how it confines the caller to the request's tenant and list it`,
      );
    }

    for (const fn of unseen) {
      failFn(
        "AUTHENTICATED_DEFINER_STALE",
        fn,
        `no SECURITY DEFINER function outside the command schemas that authenticated may execute has this signature: remove it from ${inventory}`,
      );
    }
  }

  if (directReads) {
    failures.push(...evaluateDirectReads(snapshot));
  }

  const counts = {
    tenantPolicies,
    policyExceptions: policyExceptions.listed.size,
    tenant: tenant.length,
    bySchema,
    withPolicy: tenant.filter((t) => Number(t.policies) > 0).length,
    listed: listed.size,
    stale,
    definers: snapshot.definers.length,
    anonAllowed: anon.allowed.size,
    humanEntryPoints: commands.filter(
      (c) => c.schema === "tenant_guard" && c.authenticated,
    ).length,
    platformCommands: commands.filter(
      (c) => c.schema === "platform" && c.authenticated,
    ).length,
    wrappers,
    sameTenantKeys: sameTenantKeys
      ? sameTenantKeyCounts(snapshot.tenant_references)
      : undefined,
    definerCallerChecks: definerCallerCheck
      ? countDefinerCallerChecks(
          snapshot.callable_definers,
          definerCallerExceptions,
          stripComments,
        )
      : undefined,
    storagePolicies: storagePolicyCheck
      ? countJudgedStoragePolicies(snapshot.every_policy)
      : undefined,
    directReads: directReads
      ? {
          columns: LOCKED_READ_COLUMNS.length,
          tables: STAFF_ONLY_READS.length,
        }
      : undefined,
  };

  return { ok: failures.length === 0, failures, counts };
}

/** One-line summary printed by the verifier. */
export const formatTenantRlsCatalogSummary = ({ counts: c }) =>
  `PASS: tenant RLS catalog gate: ${c.tenant} tenant tables enabled and forced (${c.withPolicy} with policies, ${c.listed} listed deny-by-default, ${c.stale} stale), ${
    c.bySchema
      ? `${Object.entries(c.bySchema)
          .map(([schema, count]) => `${schema} ${count}`)
          .join(", ")}, `
      : ""
  }${c.definers} SECURITY DEFINER functions with RLS-bypassing owners, a fixed search path and no PUBLIC EXECUTE (${c.anonAllowed ?? 0} anon-allowlisted); command lanes: ${c.humanEntryPoints ?? 0} human entry points, ${c.platformCommands ?? 0} platform commands, ${c.wrappers ?? 0} wrappers; no unadmitted table or column grant; ${c.tenantPolicies ?? 0} signed-in policies of tenant tables carry the request's tenant with each public policy lookup once a statement (${c.policyExceptions ?? 0} reviewed exceptions), none reads the token claim, no signed-in write policy stands without the grant for its command, and no tenant table is published.${c.sameTenantKeys ? ` Same-tenant keys: ${c.sameTenantKeys.scoped} carry tenant_id on both sides, ${c.sameTenantKeys.covered} are covered by one that does, ${c.sameTenantKeys.excepted} are reviewed exceptions; no composite SET NULL key nulls a NOT NULL column.` : ""}${c.definerCallerChecks ? ` Definer caller checks: ${c.definerCallerChecks.judged} request-callable SECURITY DEFINER functions (${c.definerCallerChecks.passing} call an approved caller helper, ${c.definerCallerChecks.excepted} reviewed exceptions).` : ""}${c.storagePolicies ? ` Storage policies: ${c.storagePolicies.judged} storage.objects request-role policies bind bucket_id and a caller tenant path segment.` : ""}${c.directReads ? ` Direct reads: ${c.directReads.columns} columns are granted to no signed-in role, and ${c.directReads.tables} tables admit staff alone.` : ""}`;

function readJson(root, relativePath) {
  try {
    return JSON.parse(readFileSync(path.join(root, relativePath), "utf-8"));
  } catch (error) {
    return new Error(`${relativePath}: ${error.message}`);
  }
}

const isBool = (value) => typeof value === "boolean";
const isText = (value) => typeof value === "string";

/** Throws unless every row carries the fields the evaluator reads. */
function assertSnapshotFields(snapshot) {
  const lists = [
    "cms",
    "tenant_keys",
    "tenant_references",
    "set_null_keys",
    "receipt_reissue_exposures",
    "tenant_update_violations",
    "tenant_delete_violations",
    "tables",
    "definers",
    "commands",
    "wrappers",
    "agent_token_readers",
    "agent_token_relations",
    "grants",
    "service_role_grants",
    "service_role_schemas",
    "locked_read_columns",
    "policies",
    "tenant_helpers",
    "staff_session_reach",
    "published",
    "every_policy",
    "policy_functions",
    "anchor_functions",
    "retired_rls_exceptions_open",
    "posted_tables",
    "posted_immutability_expected",
    "posted_triggers",
    "posted_mutation_grants",
  ];

  if (!lists.every((k) => Array.isArray(snapshot?.[k]))) {
    throw new Error(
      `tenant RLS catalog snapshot has no ${lists.join(", ")} lists`,
    );
  }

  const incomplete = (kind, row) =>
    new Error(
      `tenant RLS catalog snapshot ${kind} row is incomplete: ${row?.function ?? row?.relation}`,
    );

  for (const row of snapshot.tables) {
    if (
      !isText(row?.schema) ||
      !isText(row.table) ||
      !isBool(row.tenant) ||
      !isBool(row.rls) ||
      !isBool(row.force) ||
      !Number.isInteger(row.policies) ||
      !isText(row.owner) ||
      !isBool(row.owner_bypass)
    ) {
      throw incomplete("table", { relation: row?.table });
    }
  }

  for (const r of snapshot.tenant_references) {
    if (
      ![r?.table, r?.constraint, r?.parent].every(isText) ||
      !Array.isArray(r.columns) ||
      !Array.isArray(r.pairs) ||
      !isBool(r.convalidated)
    ) {
      throw incomplete("tenant reference", {
        relation: `${r?.table} ${r?.constraint}`,
      });
    }
  }

  for (const d of snapshot.definers) {
    if (
      !isBool(d?.public_execute) ||
      !isBool(d?.anon_execute) ||
      !isBool(d?.authenticated_execute) ||
      !("search_path" in d)
    ) {
      throw incomplete("definer", d);
    }
  }

  if ("callable_definers" in snapshot) {
    if (!Array.isArray(snapshot.callable_definers)) {
      throw incomplete("callable definers", { relation: "callable_definers" });
    }

    for (const d of snapshot.callable_definers) {
      if (
        ![d?.function, d?.schema, d?.language, d?.body].every(isText) ||
        ![
          "definer",
          "public_execute",
          "anon_execute",
          "authenticated_execute",
          "anon_schema_usage",
          "authenticated_schema_usage",
        ].every((k) => isBool(d?.[k]))
      ) {
        throw incomplete("callable definer", d);
      }
    }
  }

  const lane = ["authenticated", "anon", "public_execute"];

  for (const c of snapshot.commands) {
    if (
      ![...lane, "definer", "service_role"].every((k) => isBool(c?.[k])) ||
      !isText(c.language) ||
      !isText(c.body)
    ) {
      throw incomplete("command", c);
    }
  }

  for (const w of snapshot.wrappers) {
    if (
      ![...lane, "definer", "service_role"].every((k) => isBool(w?.[k])) ||
      !isText(w.body) ||
      !Array.isArray(w.settings) ||
      !w.settings.every(isText) ||
      !("search_path" in w)
    ) {
      throw incomplete("wrapper", w);
    }
  }

  for (const r of snapshot.agent_token_readers) {
    if (
      ![r?.function, r?.body].every(isText) ||
      !Array.isArray(r.settings) ||
      !r.settings.every(isText)
    ) {
      throw incomplete("agent token reader", r);
    }
  }

  for (const r of snapshot.agent_token_relations) {
    if (![r?.relation, r?.body].every(isText)) {
      throw incomplete("agent token relation", r);
    }
  }

  for (const g of snapshot.grants) {
    if (
      ![g?.relation, g?.grantee, g?.privilege, g?.kind].every(isText) ||
      !(g.column === null || isText(g.column))
    ) {
      throw incomplete("grant", g);
    }
  }

  for (const g of snapshot.service_role_grants) {
    if (
      ![g?.relation, g?.privilege, g?.kind].every(isText) ||
      !(g.column === null || isText(g.column))
    ) {
      throw incomplete("service_role grant", g);
    }
  }

  if (!snapshot.service_role_schemas.every(isText)) {
    throw incomplete("service_role schema", {
      relation: "service_role_schemas",
    });
  }

  for (const c of snapshot.locked_read_columns) {
    if (
      !isText(c?.column) ||
      !isBool(c.exists) ||
      !Array.isArray(c.readable_by) ||
      !c.readable_by.every(isText)
    ) {
      throw incomplete("locked read column", { relation: c?.column });
    }
  }

  const textOrNull = (v) => v === null || isText(v);

  for (const p of snapshot.policies) {
    if (
      ![p?.table, p?.policy, p?.cmd].every(isText) ||
      !Array.isArray(p.roles) ||
      !textOrNull(p.using) ||
      !textOrNull(p.check) ||
      !isBool(p.granted) ||
      !isBool(p.permissive) ||
      !isBool(p.writable)
    ) {
      throw incomplete("policy", { relation: `${p?.table} ${p?.policy}` });
    }
  }

  for (const h of snapshot.tenant_helpers) {
    if (![h?.function, h?.body].every(isText) || !isBool(h.root)) {
      throw incomplete("tenant helper", h);
    }
  }

  const marked = (m) =>
    m?.volatility in VOLATILITY &&
    m?.parallel in PARALLEL &&
    isText(m.function);

  for (const f of snapshot.staff_session_reach) {
    if (
      !marked(f) ||
      !isBool(f.leaf) ||
      !Array.isArray(f.calls) ||
      !f.calls.every(marked)
    ) {
      throw incomplete("staff session reach", f);
    }
  }

  if (!snapshot.published.every(isText)) {
    throw incomplete("publication", { relation: "published" });
  }

  for (const e of snapshot.every_policy) {
    if (
      ![e?.schema, e?.table, e?.policy, e?.cmd].every(isText) ||
      ("reaches_request_role" in e && !isBool(e.reaches_request_role)) ||
      !textOrNull(e.using) ||
      !textOrNull(e.check) ||
      !Array.isArray(e.functions) ||
      !e.functions.every(isText)
    ) {
      throw incomplete("policy of any schema", {
        relation: `${e?.schema}.${e?.table} ${e?.policy}`,
      });
    }
  }

  for (const f of snapshot.policy_functions) {
    if (
      ![f?.function, f?.body].every(isText) ||
      ("schema" in f && !isText(f.schema)) ||
      ("name" in f && !isText(f.name)) ||
      ("signature" in f && !isText(f.signature))
    ) {
      throw incomplete("function a policy calls", f);
    }
  }

  if (!snapshot.retired_rls_exceptions_open.every(isText)) {
    throw incomplete("retired RLS exception", {
      relation: "retired_rls_exceptions_open",
    });
  }

  for (const pt of snapshot.posted_tables) {
    if (
      ![pt?.canonical, pt?.schema, pt?.table].every(isText) ||
      typeof pt?.oid !== "number"
    ) {
      throw incomplete("posted table", { relation: pt?.canonical });
    }
  }

  if (!snapshot.posted_immutability_expected.every(isText)) {
    throw incomplete("posted expected table", {
      relation: "posted_immutability_expected",
    });
  }

  for (const t of snapshot.posted_triggers) {
    if (
      ![
        t?.table,
        t?.table_schema,
        t?.trigger,
        t?.enabled,
        t?.timing,
        t?.level,
        t?.definition,
        t?.function,
        t?.function_owner,
        t?.function_language,
        t?.function_body,
      ].every(isText) ||
      typeof t?.table_oid !== "number" ||
      !Array.isArray(t?.events) ||
      !t.events.every(isText) ||
      !Array.isArray(t?.columns) ||
      !t.columns.every(isText) ||
      !isBool(t?.has_when) ||
      !isBool(t?.deferrable) ||
      !textOrNull(t?.function_search_path)
    ) {
      throw incomplete("posted trigger", { relation: t?.table });
    }
  }

  for (const g of snapshot.posted_mutation_grants) {
    if (
      ![g?.table, g?.grantee, g?.privilege].every(isText) ||
      !(g.column === null || isText(g.column))
    ) {
      throw incomplete("posted mutation grant", { relation: g?.table });
    }
  }
}

const POSTED_TABLE_PATTERN = POSTED_IMMUTABLE_TABLES.join("|");

const ALTER_POSTED_TABLE_RE = new RegExp(
  `\\bALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?(?:"?public"?\\s*\\.\\s*)?"?(?:${POSTED_TABLE_PATTERN})"?\\b`,
  "i",
);

const ALTER_DISABLES_TRIGGER_RE =
  /\b(?:DISABLE\s+TRIGGER|ENABLE\s+(?:REPLICA\s+)?TRIGGER)\b/i;

const ALTER_REWRITES_COLUMN_TYPE_RE =
  /\bALTER\s+(?:COLUMN\s+)?(?:"[^"]+"|[a-z_][a-z0-9_$]*)\s+(?:SET\s+DATA\s+)?TYPE\b/i;

const ALTER_STRUCTURAL_EVASION_RE =
  /\b(?:RENAME\b|SET\s+SCHEMA\b)|(?:^|,)\s*DROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?(?!(?:CONSTRAINT|DEFAULT|NOT\s+NULL|EXPRESSION|IDENTITY)\b)(?:"[^"]+"|[a-z_][a-z0-9_$]*)/i;

const DROP_TABLE_STMT_RE = /^\s*DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([\s\S]+)$/i;

const POSTED_TABLE_REF_RE = new RegExp(
  `(?:^|[\\s,(])(?:"?public"?\\s*\\.\\s*)?"?(?:${POSTED_TABLE_PATTERN})"?(?=$|[\\s,);])`,
  "i",
);

const DROP_POSTED_TRIGGER_RE = new RegExp(
  `\\bDROP\\s+TRIGGER\\s+(?:IF\\s+EXISTS\\s+)?[\\s\\S]+?\\bON\\s+(?:"?public"?\\s*\\.\\s*)?"?(?:${POSTED_TABLE_PATTERN})"?\\b`,
  "i",
);

const REPLACE_POSTED_TRIGGER_RE = new RegExp(
  `\\bCREATE\\s+OR\\s+REPLACE\\s+TRIGGER\\b[\\s\\S]+?\\bON\\s+(?:"?public"?\\s*\\.\\s*)?"?(?:${POSTED_TABLE_PATTERN})"?\\b`,
  "i",
);

const REFUSE_POSTED_FN_MUTATION_RE =
  /\b(?:CREATE\s+(?:OR\s+REPLACE\s+)?|ALTER\s+|DROP\s+)FUNCTION\s+(?:IF\s+EXISTS\s+)?(?:"?private"?\s*\.\s*)?"?refuse_posted_fact_mutation"?\b/i;

const REPLICATION_ROLE_RE =
  /\b(?:SET\s+(?:LOCAL\s+|SESSION\s+)?"?session_replication_role"?\b|set_config\s*\(\s*'session_replication_role')/i;

function decodeUnicodeEscapeBody(raw, escapeChar) {
  let out = "";

  for (let i = 0; i < raw.length;) {
    if (raw[i] === escapeChar) {
      if (raw[i + 1] === escapeChar) {
        out += escapeChar;
        i += 2;
        continue;
      }

      if (
        raw[i + 1] === "+" &&
        /^[0-9a-fA-F]{6}$/.test(raw.slice(i + 2, i + 8))
      ) {
        out += String.fromCodePoint(
          Number.parseInt(raw.slice(i + 2, i + 8), 16),
        );
        i += 8;
        continue;
      }

      if (/^[0-9a-fA-F]{4}$/.test(raw.slice(i + 1, i + 5))) {
        out += String.fromCodePoint(
          Number.parseInt(raw.slice(i + 1, i + 5), 16),
        );
        i += 5;
        continue;
      }
    }

    out += raw[i];
    i += 1;
  }

  return out;
}

function decodeUnicodeSql(sql) {
  const IDENT = /[A-Za-z0-9_$]/;
  const DOLLAR = /\$([A-Za-z_][A-Za-z0-9_]*)?\$/y;
  let out = "";
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    DOLLAR.lastIndex = i;

    const dollar =
      ch === "$" && !IDENT.test(sql[i - 1] ?? "") ? DOLLAR.exec(sql) : null;

    if (dollar) {
      const close = sql.indexOf(dollar[0], i + dollar[0].length);
      const end = close === -1 ? sql.length : close + dollar[0].length;
      out += sql.slice(i, end);
      i = end;
      continue;
    }

    if (
      (ch === "u" || ch === "U") &&
      sql[i + 1] === "&" &&
      (sql[i + 2] === '"' || sql[i + 2] === "'") &&
      !IDENT.test(sql[i - 1] ?? "")
    ) {
      const q = sql[i + 2];
      let j = i + 3;
      let raw = "";

      while (j < sql.length) {
        if (sql[j] === q && sql[j + 1] === q) {
          raw += q;
          j += 2;
        } else if (sql[j] === q) {
          j += 1;
          break;
        } else {
          raw += sql[j];
          j += 1;
        }
      }

      let escapeChar = "\\";
      const uescapeMatch = /^\s*UESCAPE\s*'([^'])'/i.exec(sql.slice(j));

      if (uescapeMatch) {
        escapeChar = uescapeMatch[1];
        j += uescapeMatch[0].length;
      }

      const decoded = decodeUnicodeEscapeBody(raw, escapeChar);
      out += `${q}${decoded.replaceAll(q, q + q)}${q}`;
      i = j;
      continue;
    }

    if (ch === "'" || ch === '"') {
      const escapes =
        ch === "'" &&
        /[eE]/.test(sql[i - 1] ?? "") &&
        !IDENT.test(sql[i - 2] ?? "");

      let j = i + 1;

      while (j < sql.length) {
        if (escapes && sql[j] === "\\") {
          j += 2;
        } else if (sql[j] === ch && sql[j + 1] === ch) {
          j += 2;
        } else if (sql[j] === ch) {
          j += 1;
          break;
        } else {
          j += 1;
        }
      }

      out += sql.slice(i, j);
      i = j;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function splitSqlStatements(sql) {
  const IDENT = /[A-Za-z0-9_$]/;
  const statements = [];
  let start = 0;
  let i = 0;
  let quote = null;
  let backslashEscapes = false;
  let dollarTag = null;

  while (i < sql.length) {
    const ch = sql[i];

    if (dollarTag) {
      if (sql.startsWith(dollarTag, i)) {
        i += dollarTag.length;
        dollarTag = null;
      } else {
        i += 1;
      }

      continue;
    }

    if (quote) {
      if (backslashEscapes && ch === "\\") {
        i += 2;
      } else if (ch === quote) {
        if (sql[i + 1] === quote) {
          i += 2;
        } else {
          quote = null;
          backslashEscapes = false;
          i += 1;
        }
      } else {
        i += 1;
      }

      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      backslashEscapes =
        ch === "'" &&
        /[eE]/.test(sql[i - 1] ?? "") &&
        !IDENT.test(sql[i - 2] ?? "");
      i += 1;
      continue;
    }

    if (ch === "$" && !IDENT.test(sql[i - 1] ?? "")) {
      const m = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));

      if (m) {
        dollarTag = m[0];
        i += dollarTag.length;
        continue;
      }
    }

    if (ch === ";") {
      const part = sql.slice(start, i).trim();

      if (part) {
        statements.push(part);
      }

      start = i + 1;
    }

    i += 1;
  }

  const tail = sql.slice(start).trim();

  if (tail) {
    statements.push(tail);
  }

  return statements;
}

export function evaluatePostedMigrationSources(files) {
  const failures = [];

  for (const { file, sql } of files ?? []) {
    const decoded = decodeUnicodeSql(stripComments(String(sql ?? "")));
    const statements = splitSqlStatements(decoded);
    let disablesTrigger = false;
    let rewritesTable = false;
    let altersStructure = false;
    let redefinesFn = false;
    const setsReplicationRole = REPLICATION_ROLE_RE.test(decoded);

    for (const stmt of statements) {
      const blanked = stripComments(stmt, { blankStrings: true });
      const alterMatch = ALTER_POSTED_TABLE_RE.exec(blanked);

      if (alterMatch) {
        const rest = blanked.slice(alterMatch.index + alterMatch[0].length);

        if (ALTER_DISABLES_TRIGGER_RE.test(rest)) {
          disablesTrigger = true;
        }

        if (ALTER_REWRITES_COLUMN_TYPE_RE.test(rest)) {
          rewritesTable = true;
        }

        if (ALTER_STRUCTURAL_EVASION_RE.test(rest)) {
          altersStructure = true;
        }
      }

      const dropTableMatch = DROP_TABLE_STMT_RE.exec(blanked);

      if (dropTableMatch && POSTED_TABLE_REF_RE.test(dropTableMatch[1])) {
        altersStructure = true;
      }

      if (
        DROP_POSTED_TRIGGER_RE.test(blanked) ||
        REPLACE_POSTED_TRIGGER_RE.test(blanked)
      ) {
        disablesTrigger = true;
      }

      if (
        file !== POSTED_IMMUTABILITY_FUNCTION_FILE &&
        REFUSE_POSTED_FN_MUTATION_RE.test(blanked)
      ) {
        redefinesFn = true;
      }
    }

    if (disablesTrigger) {
      failures.push({
        code: "MIGRATION_DISABLES_POSTED_IMMUTABILITY",
        table: file,
        detail: `migration ${file} disables, downgrades, replaces or drops an immutability trigger on a posted table. ${POSTED_IMMUTABILITY_SCAN_LIMIT}`,
      });
    }

    if (rewritesTable) {
      failures.push({
        code: "MIGRATION_REWRITES_POSTED_TABLE",
        table: file,
        detail: `migration ${file} rewrites a posted table via ALTER COLUMN ... TYPE, which bypasses row triggers. ${POSTED_IMMUTABILITY_SCAN_LIMIT}`,
      });
    }

    if (altersStructure) {
      failures.push({
        code: "MIGRATION_ALTERS_POSTED_TABLE_STRUCTURE",
        table: file,
        detail: `migration ${file} runs DROP TABLE, RENAME, SET SCHEMA or DROP COLUMN on a posted immutable table. ${POSTED_IMMUTABILITY_SCAN_LIMIT}`,
      });
    }

    if (redefinesFn) {
      failures.push({
        code: "MIGRATION_REDEFINES_POSTED_IMMUTABILITY_FUNCTION",
        table: file,
        detail: `migration ${file} creates, alters or drops ${POSTED_IMMUTABILITY_FUNCTION} outside ${POSTED_IMMUTABILITY_FUNCTION_FILE}. ${POSTED_IMMUTABILITY_SCAN_LIMIT}`,
      });
    }

    if (setsReplicationRole) {
      failures.push({
        code: "MIGRATION_SETS_REPLICATION_ROLE",
        table: file,
        detail: `migration ${file} sets session_replication_role. ${POSTED_IMMUTABILITY_SCAN_LIMIT}`,
      });
    }
  }

  return failures;
}

export function buildPostedImmutabilityProbe() {
  return `BEGIN;
DO $probe$
DECLARE
  v_tenant_id UUID;
  v_entity_id UUID;
  v_fund_id UUID;
  v_donor_id UUID;
  v_gift_id UUID;
  v_line_id UUID;
  v_entry_id UUID;
  v_fact_id UUID;
  v_successor_id UUID;
  v_dating_fact_id UUID;
  v_mode TEXT;
  v_tbl TEXT;
  v_row_id UUID;
  v_col TEXT;
  v_col_count INTEGER;
  v_refused BOOLEAN;
  v_msg TEXT;
BEGIN
  SET CONSTRAINTS ALL DEFERRED;

  INSERT INTO public.tenants (name, slug)
  VALUES ('Posted Immutability Probe', 'posted-immutability-probe-' || pg_catalog.gen_random_uuid()::TEXT)
  RETURNING id INTO v_tenant_id;

  INSERT INTO public.legal_entities (tenant_id, name, legal_name, country_code, currency, tax_id)
  VALUES (v_tenant_id, 'Probe Entity', 'Probe Legal Entity', 'US', 'usd', '12-3456789')
  RETURNING id INTO v_entity_id;

  INSERT INTO public.funds (tenant_id, legal_entity_id, name)
  VALUES (v_tenant_id, v_entity_id, 'Probe Fund')
  RETURNING id INTO v_fund_id;

  INSERT INTO public.donors (tenant_id, party_id, name)
  VALUES (
    v_tenant_id,
    public.donor_party_for_insert(v_tenant_id, NULL, 'Probe Donor', NULL),
    'Probe Donor'
  )
  RETURNING id INTO v_donor_id;

  INSERT INTO public.posted_gifts (
    tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
    amount, currency, gift_date, receipt_eligibility, posted_by_mode
  )
  VALUES (
    v_tenant_id, 'immutability_probe:' || v_tenant_id::TEXT, 'manual', v_donor_id, v_entity_id,
    100, 'usd', CURRENT_DATE, 'eligible', 'human'
  )
  RETURNING id INTO v_gift_id;

  INSERT INTO public.posted_gift_lines (
    tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, is_fee_cover, amount
  )
  VALUES (v_tenant_id, v_gift_id, v_entity_id, 'usd', 1, v_fund_id, false, 100)
  RETURNING id INTO v_line_id;

  INSERT INTO public.posted_gift_entries (
    tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency,
    entry_kind, amount_delta_cents, source_key
  )
  VALUES (
    v_tenant_id, v_gift_id, v_line_id, v_entity_id, 'usd',
    'correction_delta', 50, 'probe:' || v_tenant_id::TEXT
  )
  RETURNING id INTO v_entry_id;

  INSERT INTO public.gift_receipt_facts (
    tenant_id, posted_gift_id, legal_entity_id, donor_id,
    receipt_number, facts_version, fact_reason,
    donor_legal_name, issuer_legal_name, issuer_country_code, issuer_tax_id,
    currency, gift_date, total_amount_cents, tax_deductible_amount_cents, lines_snapshot
  )
  VALUES (
    v_tenant_id, v_gift_id, v_entity_id, v_donor_id,
    1, 1, 'initial',
    'Probe Donor', 'Probe Legal Entity', 'US', '12-3456789',
    'usd', CURRENT_DATE, 100, 100, '[{"line_number":1,"amount":100}]'::jsonb
  )
  RETURNING id INTO v_fact_id;

  IF to_regclass('public.posted_gift_successors') IS NOT NULL THEN
    INSERT INTO public.posted_gift_successors (
      tenant_id, posted_gift_id, revision, command_id, command_digest, action,
      is_anonymous, reason, actor_user_id, actor_assignment_id
    ) VALUES (
      v_tenant_id, v_gift_id, 1, gen_random_uuid(), sha256('probe'::bytea), 'anonymity_correction',
      true, 'Immutability probe', gen_random_uuid(), gen_random_uuid()
    ) RETURNING id INTO STRICT v_successor_id;
  END IF;

  IF to_regclass('public.contribution_dating_facts') IS NOT NULL THEN
    INSERT INTO public.contribution_dating_facts (
      tenant_id, posted_gift_id, legal_entity_id, currency, gift_method, delivery_basis,
      policy_identity, policy_version, policy_digest, time_zone, gift_date, tax_year, idempotency_key
    ) VALUES (
      v_tenant_id, v_gift_id, v_entity_id, 'usd', 'cash', 'received',
      'probe', 1, 'probe', 'UTC', CURRENT_DATE, EXTRACT(YEAR FROM CURRENT_DATE)::INTEGER, 'probe'
    ) RETURNING id INTO STRICT v_dating_fact_id;
  END IF;

  SET CONSTRAINTS ALL IMMEDIATE;

  FOREACH v_mode IN ARRAY ARRAY['origin', 'replica'] LOOP
    PERFORM pg_catalog.set_config('session_replication_role', v_mode, true);

    FOR v_tbl, v_row_id IN
      SELECT t.tbl, t.row_id
        FROM (VALUES
          ('posted_gifts', v_gift_id),
          ('posted_gift_lines', v_line_id),
          ('posted_gift_entries', v_entry_id),
          ('gift_receipt_facts', v_fact_id),
          ('posted_gift_successors', v_successor_id),
          ('contribution_dating_facts', v_dating_fact_id)
        ) AS t(tbl, row_id)
       WHERE t.row_id IS NOT NULL
    LOOP
      v_col_count := 0;
      FOR v_col IN
        SELECT a.attname
          FROM pg_catalog.pg_attribute AS a
         WHERE a.attrelid = pg_catalog.format('public.%I', v_tbl)::regclass
           AND a.attnum > 0
           AND NOT a.attisdropped
           AND a.attgenerated = ''
         ORDER BY a.attnum
      LOOP
        v_col_count := v_col_count + 1;
        v_refused := false;
        BEGIN
          EXECUTE pg_catalog.format(
            'UPDATE public.%I SET %I = %I WHERE id = $1',
            v_tbl,
            v_col,
            v_col
          ) USING v_row_id;
        EXCEPTION WHEN check_violation THEN
          v_msg := SQLERRM;
          v_refused := (v_msg = 'posted_fact_immutable');
        END;
        IF NOT v_refused THEN
          RAISE EXCEPTION 'owner UPDATE on public.%.% was not refused in % mode', v_tbl, v_col, v_mode;
        END IF;
      END LOOP;

      IF v_col_count = 0 THEN
        RAISE EXCEPTION 'posted immutability probe found zero columns on public.%', v_tbl;
      END IF;

      v_refused := false;
      BEGIN
        EXECUTE pg_catalog.format('DELETE FROM public.%I WHERE id = $1', v_tbl)
          USING v_row_id;
      EXCEPTION WHEN check_violation THEN
        v_msg := SQLERRM;
        v_refused := (v_msg = 'posted_fact_immutable');
      END;
      IF NOT v_refused THEN
        RAISE EXCEPTION 'owner DELETE on public.% was not refused in % mode', v_tbl, v_mode;
      END IF;

      v_refused := false;
      BEGIN
        EXECUTE pg_catalog.format('TRUNCATE TABLE public.%I CASCADE', v_tbl);
      EXCEPTION WHEN check_violation THEN
        v_msg := SQLERRM;
        v_refused := (v_msg = 'posted_fact_immutable');
      END;
      IF NOT v_refused THEN
        RAISE EXCEPTION 'owner TRUNCATE on public.% was not refused in % mode', v_tbl, v_mode;
      END IF;
    END LOOP;
  END LOOP;

  PERFORM pg_catalog.set_config('session_replication_role', 'origin', true);
END
$probe$;
ROLLBACK;
`;
}

/**
 * Runs the catalog query through psql (the census pattern) and evaluates it
 * against the exception list and the anon allowlist. Throws when psql fails
 * or prints no complete snapshot.
 */
export function runTenantRlsCatalogGate({
  databaseUrl,
  psqlBin = "psql",
  root = repoRoot,
  authenticatedDefiners,
  appliedThrough,
}) {
  catalogRuleHolds("DEFINER_SEARCH_PATH_EMPTY", appliedThrough);
  const migrationsDir = path.join(root, "supabase", "migrations");

  const migrationNames = existsSync(migrationsDir)
    ? readdirSync(migrationsDir)
        .filter((fileName) => /^\d{14}_.+\.sql$/.test(fileName))
        .sort()
    : [];

  if (
    appliedThrough !== undefined &&
    !migrationNames.some((file) => file.startsWith(`${appliedThrough}_`))
  ) {
    throw new Error(
      `appliedThrough ${appliedThrough} names no migration in supabase/migrations`,
    );
  }

  const exceptions = readJson(root, TENANT_RLS_EXCEPTIONS_PATH);
  const anonAllowlist = readJson(root, ANON_DEFINER_ALLOWLIST_PATH);
  const policyExceptions = readJson(root, TENANT_POLICY_EXCEPTIONS_PATH);

  const definerCallerExceptions = readJson(
    root,
    DEFINER_CALLER_CHECK_EXCEPTIONS_PATH,
  );

  const stdout = runPsqlQuery({
    databaseUrl,
    sql: CATALOG_STATEMENT,
    psqlBin,
    cwd: root,
  });

  const line = stdout.trim().split("\n").pop() ?? "";
  let snapshot;

  try {
    snapshot = JSON.parse(line);
  } catch {
    throw new Error(
      `tenant RLS catalog query printed no snapshot: ${line.slice(0, 200)}`,
    );
  }

  assertSnapshotFields(snapshot);

  const result = evaluateTenantRlsCatalog(
    snapshot,
    exceptions,
    anonAllowlist,
    policyExceptions,
    undefined,
    undefined,
    undefined,
    undefined,
    readJson(root, SESSION_CLAIM_REVIEW_PATH),
    authenticatedDefiners,
    appliedThrough,
    definerCallerExceptions,
  );

  if (existsSync(migrationsDir)) {
    const migrationFiles = migrationNames.map((file) => ({
      file,
      sql: readFileSync(path.join(migrationsDir, file), "utf-8"),
    }));

    const migrationFailures = evaluatePostedMigrationSources(migrationFiles);

    if (migrationFailures.length > 0) {
      result.failures.push(...migrationFailures);
      result.ok = false;
    }
  } else if (result.ok) {
    result.failures.push({
      code: "MIGRATIONS_DIR_MISSING",
      table: "supabase/migrations",
      detail: `migrations directory missing at ${migrationsDir}`,
    });
    result.ok = false;
  }

  return result;
}
