type DesignedWrite = { tables: string[]; reason: string };

type OpenDefectWrite = DesignedWrite & { finding: string };

type GhostDifference = {
  argument: string;
  answer: string | string[];
  reason: string;
};

export const PUBLIC_BY_DESIGN = new Map<
  string,
  { address: string; reason: string }
>(
  Object.entries({
    "public.admit_public_media": {
      address: "p_host",
      reason: "Tells the public website whose published image this is",
    },
    "public.admit_public_request": {
      address: "p_host",
      reason: "Tells the public website whose site a web address is",
    },
    "public.admit_public_request_v2": {
      address: "p_host",
      reason: "Tells the public website whose site a web address is",
    },
    "public.check_website_hand_off": {
      address: "p_site_id",
      reason: "Confirms that a sign-in may return to a site's public address",
    },
    "public.checkout_giving_config": {
      address: "p_host",
      reason: "Tells the public giving page who receives the gift",
    },
    "public.list_public_organization_funds": {
      address: "p_host",
      reason: "Lists the funds an organization shows on its public website",
    },
    "public.read_public_old_address": {
      address: "p_host",
      reason:
        "Returns only an admitted successor on the website serving this host",
    },
    "public.read_public_page_trail": {
      address: "p_host",
      reason:
        "Returns only live, listed, screened ancestor breadcrumbs on the website serving this host",
    },
    "public.read_public_project_frame": {
      address: "p_host",
      reason: "Returns the project shown on a published project page",
    },
    "public.read_public_release": {
      address: "p_host",
      reason: "Returns a page an organization published on its public website",
    },
    "public.read_public_site": {
      address: "p_host",
      reason: "Returns the name and menu of a public website",
    },
    "public.read_public_worker_frame": {
      address: "p_host",
      reason: "Returns the worker shown on a published worker page",
    },
    "public.resolve_donor_account_name": {
      address: "p_label",
      reason:
        "Tells the donor app whose donor account an address belongs to, and the name its sign-in page shows",
    },
    "public.resolve_home_host": {
      address: "p_host",
      reason:
        "Tells the public website where its organization's donors sign in",
    },
    "public.resolve_verified_host": {
      address: "p_host",
      reason: "Tells every app whose organization a verified web address is",
    },
  }),
);

const claimAttempt: DesignedWrite = {
  tables: ["public.audit_logs"],
  reason:
    "Logs the caller's own claim attempt with the organization it names, which the caller has not joined yet",
};

const platformStop: DesignedWrite = {
  tables: [
    "public.eve_governance_state",
    "public.eve_launch_manifests",
    "public.eve_launch_records",
  ],
  reason:
    "A platform operator's emergency stop: it ends every active Eve launch on the platform",
};

export const WRITES_BY_DESIGN = new Map<string, DesignedWrite>(
  Object.entries({
    "public.engage_eve_emergency_off": platformStop,
    "public.redeem_account_claim": claimAttempt,
    "public.start_account_claim": claimAttempt,
    "tenant_guard.engage_eve_emergency_off": platformStop,
    "tenant_guard.redeem_account_claim": claimAttempt,
    "tenant_guard.start_account_claim": claimAttempt,
  }),
);

export const OPEN_DEFECT_WRITES = new Map<string, OpenDefectWrite>();

const inBothSchemas = (name: string, differences: GhostDifference[]) =>
  ["public", "tenant_guard"].map((schema): [string, GhostDifference[]] => [
    `${schema}.${name}`,
    differences,
  ]);

const takenRowId = (argument: string, key: string): GhostDifference => ({
  argument,
  answer: `refused 23505 duplicate key value violates unique constraint "${key}"`,
  reason:
    "The ID sent for a new row is already in use: the refusal says that, and nothing else about the row",
});

const takenAuditId = takenRowId("p_audit_id", "eve_audit_events_pkey");

const takenDecisionId = takenRowId(
  "p_decision_id",
  "eve_policy_decisions_pkey",
);

export const GHOST_DIFF_ALLOWLIST = new Map<string, GhostDifference[]>([
  ...inBothSchemas("apply_eve_budget_emergency_override", [
    {
      argument: "p_override_id",
      answer: "refused 23505 eve_budget_override_identity_reused",
      reason:
        "The ID sent for a new override is already in use: the refusal says that, and nothing else about the row",
    },
  ]),
  ...inBothSchemas("claim_eve_session_ownership_for_session", [
    {
      argument: "p_session_id",
      answer: "refused 42501 eve_session_ownership_denied",
      reason:
        "A session has one owner on the whole platform: a session another person owns is refused, and an unused one is claimed",
    },
  ]),
  ...inBothSchemas("consult_eve_policy_for_session", [
    takenAuditId,
    takenDecisionId,
  ]),
  ...inBothSchemas("consult_eve_runtime_budget_for_session", [
    takenAuditId,
    takenDecisionId,
  ]),
  ...inBothSchemas("create_eve_admin_memory_entry", [takenAuditId]),
  ...inBothSchemas("delete_eve_admin_memory_entry", [takenAuditId]),
  ...inBothSchemas("make_agent", [
    {
      argument: "p_agent_id",
      answer: "refused 23505 an agent cannot be made with this id",
      reason:
        "The ID of a new agent is one the caller makes up, a UUID: a refusal tells nothing about a record they could have known",
    },
  ]),
  ...inBothSchemas("record_eve_governance_decision_for_session", [
    {
      argument: "p_record",
      answer: [
        "refused 42501 eve_run_summary_identity_reused",
        'refused 42501 new row violates row-level security policy (using expression) for table "eve_run_summaries"',
      ],
      reason:
        "The ID sent for a new run is already in use: Postgres 17.11 lets the command itself say that, 17.12 lets row security say it first, and neither says anything else about the row",
    },
  ]),
  ...inBothSchemas("request_eve_policy_approval_for_session", [takenAuditId]),
  ...inBothSchemas("set_eve_admin_memory_auto_save_setting", [takenAuditId]),
  ...inBothSchemas("start_agent_connection", [
    {
      argument: "p_request_id",
      answer: "refused p0002 no request with that id",
      reason:
        "The ID of a new request is one the caller makes up, a UUID: a refusal tells nothing about a record they could have known",
    },
  ]),
  ...inBothSchemas("update_eve_admin_memory_entry", [takenAuditId]),
]);

const UNREACHED_BY_REASON: [string, string[]][] = [
  [
    "Answers only a request that names its own caller's open operator support grant; these callers name a membership",
    [
      "authz.request_support_grant()",
      "authz.support_grant_selected()",
      "authz.support_read()",
      "public.current_support_access()",
    ],
  ],
  [
    "Integrity reads and repairs require a started scope and the one-time start is not installed yet",
    [
      "public.read_field_account_integrity(uuid, text, uuid)",
      "public.repair_field_account_integrity_case(uuid, uuid, bigint, uuid, uuid)",
      "tenant_guard.read_field_account_integrity(uuid, text, uuid)",
      "tenant_guard.repair_field_account_integrity_case(uuid, uuid, bigint, uuid, uuid)",
    ],
  ],
  [
    "Answers yes or no about the caller or the request, and names no row",
    [
      "auth.role()",
      "authz.assignment_holds(text)",
      "authz.assignment_is(authz.membership_role, authz.staff_role[])",
      "authz.assignment_is_tenant_admin()",
      "authz.caller_is_verified_operator()",
      "authz.has_membership(uuid, authz.membership_role[])",
      "authz.has_staff_membership(uuid, authz.staff_role[])",
      "authz.staff_read()",
      "public.caller_has_donor_history()",
      "public.caller_has_donor_history_at(uuid)",
      "public.caller_is_platform_operator()",
      "public.check_ins_offered(uuid)",
      "public.current_user_never_staff()",
      "public.donor_own_news_opt_out()",
      "public.starting_guide_invitation_hidden(uuid)",
      "tenant_guard.check_ins_offered(uuid)",
      "tenant_guard.starting_guide_invitation_hidden(uuid)",
    ],
  ],
  [
    "Repeats the organization that the request itself names",
    [
      "authz.caller_member_care_tenant_ids()",
      "authz.caller_tenant_ids()",
      "authz.current_tenant_id()",
      "authz.request_tenant_id()",
      "public.current_user_memberships(uuid)",
    ],
  ],
  [
    "Answers three counts of the organization that the request itself names",
    ["public.staff_home_counts(uuid)"],
  ],
  [
    "Names the import that is running: neither organization has one, because it would block commit_import",
    ["public.read_active_import()", "tenant_guard.read_active_import(uuid)"],
  ],
  [
    "Works on the values it is given and reads no table",
    [
      "authz.crm_search_fold(text)",
      "authz.crm_search_name_keys(text)",
      "authz.crm_search_pairs(text)",
      "authz.ministry_update_asset_ids(text, jsonb)",
      "authz.search_matches(text, text, text)",
      "authz.search_term(text)",
      "authz.staff_party_name(text, text, text)",
      "authz.staff_party_phone(text, text, text)",
      "public.worker_public_display_name(text, text, text)",
    ],
  ],
  [
    "Answers only the session that began the request, which the sweep's own session did not; agent-consent.realstack sends another organization's request to each",
    [
      "public.allow_agent_connection(uuid, uuid, uuid, uuid, text[], bytea)",
      "public.check_agent_client(uuid, uuid, text)",
      "public.refuse_agent_connection(uuid, uuid)",
      "tenant_guard.allow_agent_connection(uuid, uuid, uuid, uuid, text[], bytea)",
      "tenant_guard.check_agent_client(uuid, uuid, text)",
      "tenant_guard.refuse_agent_connection(uuid, uuid)",
    ],
  ],
  [
    "Answers a status and dates, which name no row",
    ["public.account_claim_status(uuid)"],
  ],
  [
    "Its query ends in WHERE false, so it never returns a row",
    ["public.post_comment_authors(uuid)"],
  ],
  [
    "Answers only while the caller's organization is suspended, and both seeded organizations are active",
    [
      "public.current_user_in_suspended_organization(text)",
      "public.current_user_suspended_donor_assignments()",
    ],
  ],
  [
    "Reads platform-wide Eve settings, which belong to no organization",
    [
      "public.read_eve_approval_policy_catalog_for_session(uuid)",
      "public.read_eve_governance_snapshot_for_session(uuid)",
      "public.read_eve_model_policy_by_id(uuid, uuid)",
      "public.read_eve_model_policy_catalog(uuid, integer)",
      "public.read_eve_model_policy_versions(uuid, integer, integer)",
      "public.read_eve_retention_categories_for_session(uuid)",
      "tenant_guard.read_eve_approval_policy_catalog_for_session(uuid)",
      "tenant_guard.read_eve_governance_snapshot_for_session(uuid)",
      "tenant_guard.read_eve_model_policy_by_id(uuid, uuid)",
      "tenant_guard.read_eve_model_policy_catalog(uuid, integer)",
      "tenant_guard.read_eve_model_policy_versions(uuid, integer, integer)",
      "tenant_guard.read_eve_retention_categories_for_session(uuid)",
    ],
  ],
  [
    "Refused: a platform operator's command, which works across organizations by design",
    [
      "platform.activate_eve_launch_manifest(uuid, uuid, text, uuid, bigint, text)",
      "platform.activate_eve_model_policy(uuid, uuid, uuid, uuid)",
      "platform.apply_eve_model_budget_override(uuid, uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamp with time zone, text, uuid)",
      "platform.change_imports_sweep(text, text, text, integer)",
      "platform.change_imports_switch(uuid, text, boolean, integer, jsonb, boolean)",
      "platform.close_eve_launch_canary(uuid, uuid, text, jsonb, text)",
      "platform.create_eve_model_policy_draft(uuid, jsonb, text, uuid)",
      "platform.designate_first_home(uuid, text, text)",
      "platform.end_support_access(uuid)",
      "platform.evaluate_eve_model_policy_draft(uuid, uuid, text, text, jsonb, uuid)",
      "platform.eve_history(integer)",
      "platform.eve_retention_claim_artifact(uuid)",
      "platform.eve_retention_expire_audit_event(uuid)",
      "platform.eve_retention_expire_manifest(uuid)",
      "platform.eve_retention_expire_notification(uuid)",
      "platform.eve_retention_expire_run_summary(uuid)",
      "platform.eve_retention_expire_unowned(integer)",
      "platform.eve_retention_finalize_artifact(uuid)",
      "platform.eve_retention_list_expired_artifacts(integer)",
      "platform.eve_retention_list_expired_manifests(integer)",
      "platform.eve_retention_list_expired_notifications(integer)",
      "platform.eve_retention_list_expired_records(integer)",
      "platform.eve_retention_release_artifact(uuid, timestamp with time zone)",
      "platform.grant_eve_launch_permission(uuid, uuid, text, boolean, text)",
      "platform.imports_sweep_settings()",
      "platform.imports_switches(uuid)",
      "platform.issue_admin_invitation(uuid, text, text, text)",
      "platform.issue_operator_handoff(uuid, uuid, text, text, uuid, text, bytea, bytea, bytea)",
      "platform.lock_login(uuid, text)",
      "public.lock_login(uuid, text)",
      "platform.open_support_access(uuid, text, integer)",
      "platform.open_support_grants()",
      "platform.operator_handoff_target(uuid, uuid, text, text)",
      "platform.operator_organizations(text, integer)",
      "platform.operator_session()",
      "platform.provision_tenant(text, text, text, text, text, text)",
      "platform.provision_tenant(text, text, text, text, text, text, text)",
      "platform.read_eve_governance_view(uuid)",
      "platform.read_operator_domain_onboarding(uuid)",
      "platform.record_domain_attachment(uuid, text, text)",
      "platform.record_global_imports_gate_evidence(text, text, text)",
      "platform.record_imports_gate_evidence(uuid, text, text, text)",
      "platform.review_eve_launch_manifest(uuid, uuid, text, text, text)",
      "platform.rollback_eve_model_policy(uuid, uuid, uuid)",
      "platform.set_eve_kill_switch(uuid, text, boolean, bigint, uuid, text)",
      "platform.set_eve_release_control(uuid, text, bigint, text)",
      "platform.set_import_reversal_everywhere(boolean, integer)",
      "platform.set_tenant_status(uuid, text, text)",
      "platform.start_first_domain_verification(uuid, text, uuid, text[], text, text)",
      "platform.tenant_operators(uuid)",
      "platform.touch_operator_domain_verification_check(uuid, uuid)",
      "public.activate_eve_launch_manifest(uuid, text, uuid, bigint, text)",
      "public.change_imports_sweep(text, text, text, integer)",
      "public.change_imports_switch(uuid, text, boolean, integer, jsonb, boolean)",
      "public.close_eve_launch_canary(uuid, text, jsonb, text)",
      "public.designate_first_home(uuid, text, text)",
      "public.end_support_access(uuid)",
      "public.grant_eve_launch_permission(uuid, text, boolean, text)",
      "public.imports_sweep_settings()",
      "public.imports_switches(uuid)",
      "public.issue_admin_invitation(uuid, text, text, text)",
      "public.issue_operator_handoff(uuid, uuid, text, text, uuid, text, bytea, bytea, bytea)",
      "public.open_support_access(uuid, text, integer)",
      "public.open_support_grants()",
      "public.operator_handoff_target(uuid, uuid, text, text)",
      "public.operator_organizations(text, integer)",
      "public.platform_activate_eve_model_policy(uuid, uuid, uuid, uuid)",
      "public.platform_apply_eve_model_budget_override(uuid, uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamp with time zone, text, uuid)",
      "public.platform_create_eve_model_policy_draft(uuid, jsonb, text, uuid)",
      "public.platform_evaluate_eve_model_policy_draft(uuid, uuid, text, text, jsonb, uuid)",
      "public.platform_eve_history(integer)",
      "public.platform_eve_retention_claim_artifact(uuid)",
      "public.platform_eve_retention_expire_audit_event(uuid)",
      "public.platform_eve_retention_expire_manifest(uuid)",
      "public.platform_eve_retention_expire_notification(uuid)",
      "public.platform_eve_retention_expire_run_summary(uuid)",
      "public.platform_eve_retention_expire_unowned(integer)",
      "public.platform_eve_retention_finalize_artifact(uuid)",
      "public.platform_eve_retention_list_expired_artifacts(integer)",
      "public.platform_eve_retention_list_expired_manifests(integer)",
      "public.platform_eve_retention_list_expired_notifications(integer)",
      "public.platform_eve_retention_list_expired_records(integer)",
      "public.platform_eve_retention_release_artifact(uuid, timestamp with time zone)",
      "public.platform_operator_session()",
      "public.platform_rollback_eve_model_policy(uuid, uuid, uuid)",
      "public.provision_tenant(text, text, text, text, text, text)",
      "public.provision_tenant(text, text, text, text, text, text, text)",
      "public.read_eve_governance_view_for_operator(uuid)",
      "public.read_operator_domain_onboarding(uuid)",
      "public.record_domain_attachment(uuid, text, text)",
      "public.record_global_imports_gate_evidence(text, text, text)",
      "public.record_imports_gate_evidence(uuid, text, text, text)",
      "public.review_eve_launch_manifest(uuid, text, text, text)",
      "public.set_eve_kill_switch_for_operator(uuid, text, boolean, bigint, uuid, text)",
      "public.set_eve_release_control(text, bigint, text)",
      "public.set_import_reversal_everywhere(boolean, integer)",
      "public.set_tenant_status(uuid, text, text)",
      "public.start_first_domain_verification(uuid, text, uuid, text[], text, text)",
      "public.tenant_operators(uuid)",
      "public.touch_operator_domain_verification_check(uuid, uuid)",
    ],
  ],
  [
    "Finds no invitation: the seed holds only the digest of its secret token",
    [
      "public.accept_membership_invitation(text, text)",
      "tenant_guard.accept_membership_invitation(text, text)",
    ],
  ],
  [
    "Finds no monthly gift proof: the seed holds none with the token it is sent",
    [
      "public.redeem_recurring_proof(uuid, text, text, bytea)",
      "tenant_guard.redeem_recurring_proof(uuid, text, text, bytea)",
    ],
  ],
  [
    "Finds nothing: the seed holds no page that a worker restriction took down",
    [
      "public.site_pages_withdrawn_for_safety()",
      "public.worker_withdrawn_pages(uuid)",
    ],
  ],
  [
    "Finds nothing: the seed holds no partner whom a missionary removed from partners-only updates",
    ["public.missionary_removed_update_readers(uuid[])"],
  ],
  [
    "Answers only the staff roles that hold Security Clearance and how many people that is, which are the same in both organizations",
    [
      "public.read_security_clearance()",
      "tenant_guard.read_security_clearance(uuid)",
    ],
  ],
  [
    "Refused after finding the caller's worker: the caller holds Security Clearance, so there is nothing to ask for",
    [
      "public.request_identity_access(uuid, uuid, text, integer)",
      "public.start_identity_emergency(uuid, uuid, text)",
      "tenant_guard.request_identity_access(uuid, uuid, uuid, text, integer)",
      "tenant_guard.start_identity_emergency(uuid, uuid, uuid, text)",
    ],
  ],
  [
    "Refused after finding the caller's domain: it is already active",
    [
      "public.activate_domain(uuid, text)",
      "tenant_guard.activate_domain(uuid, text)",
    ],
  ],
  [
    "Refused: it is sent a policy that is not the platform's active one",
    [
      "public.activate_eve_model_policy_for_session(uuid, uuid, uuid, uuid)",
      "tenant_guard.activate_eve_model_policy_for_session(uuid, uuid, uuid, uuid)",
    ],
  ],
  [
    "Refused: it acts on the platform's policies only, and each seeded policy belongs to an organization",
    [
      "public.evaluate_eve_model_policy_draft_for_session(uuid, uuid, text, text, jsonb, uuid)",
      "tenant_guard.evaluate_eve_model_policy_draft_for_session(uuid, uuid, text, text, jsonb, uuid)",
    ],
  ],
  [
    "Refused: the seeded policy is not active",
    [
      "public.apply_eve_model_budget_override_for_session(uuid, uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamp with time zone, text, uuid)",
      "tenant_guard.apply_eve_model_budget_override_for_session(uuid, uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamp with time zone, text, uuid)",
    ],
  ],
  [
    "Refused: the platform has no active model policy to roll back",
    [
      "public.rollback_eve_model_policy_for_session(uuid, uuid, uuid)",
      "tenant_guard.rollback_eve_model_policy_for_session(uuid, uuid, uuid)",
    ],
  ],
  [
    "Refused after finding the caller's invoice case: it is not waiting to be adopted",
    [
      "public.adopt_recurring_invoice_case(uuid, uuid, jsonb, text)",
      "tenant_guard.adopt_recurring_invoice_case(uuid, uuid, jsonb, text)",
    ],
  ],
  [
    "Refused after finding the caller's session: the sent conflict is not valid",
    [
      "public.append_eve_shared_context_claim_for_session(uuid, jsonb, jsonb)",
      "tenant_guard.append_eve_shared_context_claim_for_session(uuid, jsonb, jsonb)",
    ],
  ],
  [
    "Refused after finding the caller's gift: a hold is still open on it",
    [
      "public.approve_and_post_staged_gift(uuid, uuid, timestamp with time zone, uuid, text)",
      "tenant_guard.approve_and_post_staged_gift(uuid, uuid, timestamp with time zone, uuid, text)",
    ],
  ],
  [
    "Refused after finding the caller's monthly gift: the seeded card setup does not match it",
    [
      "public.attach_recurring_setup(uuid, uuid, text)",
      "tenant_guard.attach_recurring_setup(uuid, uuid, text)",
    ],
  ],
  [
    "Refused after finding the caller's monthly gift: the sent amount does not fit its line",
    [
      "public.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text)",
      "tenant_guard.change_recurring_amount(uuid, uuid, uuid, bigint, bigint, integer, text)",
    ],
  ],
  [
    "Refused after finding the caller's monthly gift: the call names a fund and a missionary, and a line goes to one",
    [
      "public.change_recurring_destination(uuid, uuid, uuid, uuid, uuid, date, integer, text)",
      "tenant_guard.change_recurring_destination(uuid, uuid, uuid, uuid, uuid, date, integer, text)",
    ],
  ],
  [
    "Refused after finding the caller's monthly gift: the seeded gift has one line, and the last line only stops with the gift",
    [
      "public.end_recurring_line(uuid, uuid, uuid, date, integer, text)",
      "tenant_guard.end_recurring_line(uuid, uuid, uuid, date, integer, text)",
    ],
  ],
  [
    "Refused: the one-argument disconnect assumes no moved domains or outstanding lookups, and the caller has both",
    [
      "public.disconnect_tenant_email_settings(uuid)",
      "tenant_guard.disconnect_tenant_email_settings(uuid)",
    ],
  ],
  [
    "Refused: the sent setup of a public address does not exist",
    [
      "public.request_reply_route_check(uuid, uuid, uuid, integer, uuid)",
      "tenant_guard.request_reply_route_check(uuid, uuid, uuid, integer, uuid)",
    ],
  ],
  [
    "Refused: the sent document is not a valid launch manifest",
    [
      "public.create_eve_launch_manifest(uuid, jsonb, text)",
      "tenant_guard.create_eve_launch_manifest(uuid, uuid, jsonb, text)",
    ],
  ],
  [
    "Refused: the sent document is not a valid model policy",
    [
      "public.create_eve_model_policy_draft_for_session(uuid, jsonb, text, uuid)",
      "tenant_guard.create_eve_model_policy_draft_for_session(uuid, jsonb, text, uuid)",
    ],
  ],
  [
    "Refused after finding the caller's approval: its seeded action is not in the platform catalog",
    [
      "public.decide_eve_policy_approval_for_session(uuid, uuid, boolean, text, uuid)",
      "tenant_guard.decide_eve_policy_approval_for_session(uuid, uuid, boolean, text, uuid)",
    ],
  ],
  [
    "Refused: an organization's own name is never made its home by this command",
    [
      "public.designate_home(uuid, text)",
      "tenant_guard.designate_home(uuid, text)",
    ],
  ],
  [
    "Refused: the seeded provider work holds no evidence to allocate",
    [
      "public.parked_allocation_destinations(text, uuid, integer, uuid, text, uuid[])",
      "tenant_guard.parked_allocation_destinations(uuid, text, uuid, integer, uuid, text, uuid[])",
    ],
  ],
  [
    "Refused after finding the caller's provider work: it holds no evidence to resolve",
    [
      "public.resolve_parked_provider_work(text, uuid, integer, text, text, boolean, uuid, jsonb)",
      "tenant_guard.resolve_parked_provider_work(uuid, text, uuid, integer, text, text, boolean, uuid, jsonb)",
    ],
  ],
  [
    "Refused after finding the caller's monthly gift: the sent revision is not current",
    [
      "public.prepare_recurring_pm_setup(uuid, uuid, integer)",
      "tenant_guard.prepare_recurring_pm_setup(uuid, uuid, integer)",
    ],
  ],
  [
    "Refused after finding the caller's policy: the sent revision is not current",
    [
      "public.set_contribution_approval_policy(text, text[], text[], text, boolean, bigint, text)",
    ],
  ],
  [
    "Refused after finding the caller's gift: the sent version of its effect is not current",
    [
      "public.apply_reviewed_gift_item(uuid, uuid, text, jsonb, integer, text, boolean, text)",
      "public.decide_reviewed_gift_change(uuid, text, text, boolean, text)",
      "public.request_reviewed_gift_change(uuid, uuid, text, jsonb, integer, text, boolean, text)",
      "tenant_guard.apply_reviewed_gift_item(uuid, uuid, uuid, text, jsonb, integer, text, boolean, text)",
      "tenant_guard.decide_reviewed_gift_change(uuid, uuid, text, text, boolean, text)",
      "tenant_guard.request_reviewed_gift_change(uuid, uuid, uuid, text, jsonb, integer, text, boolean, text)",
    ],
  ],
  [
    "Refused after finding the caller's site: the sent page family is not a real one",
    [
      "public.request_site_publish(uuid, uuid, uuid, uuid, text, text, uuid, uuid, uuid[], uuid[], uuid, timestamp with time zone, text, text, uuid[], uuid[], text[], text[], jsonb, jsonb, timestamp with time zone, uuid, text, uuid, uuid)",
      "tenant_guard.request_site_publish(uuid, uuid, uuid, uuid, text, text, uuid, uuid, uuid[], uuid[], uuid, timestamp with time zone, text, text, uuid[], uuid[], text[], text[], jsonb, jsonb, timestamp with time zone, uuid, text, uuid, uuid)",
    ],
  ],
  [
    "Refused after finding the caller's import: the seeded import is in another phase",
    [
      "public.confirm_import_addresses(uuid, text, text)",
      "public.resume_import(uuid, text, text)",
      "public.reverse_import(uuid, text, text)",
      "public.start_import_dry_run(uuid)",
      "tenant_guard.confirm_import_addresses(uuid, uuid, text, text)",
      "tenant_guard.resume_import(uuid, uuid, text, text)",
      "tenant_guard.reverse_import(uuid, uuid, text, text)",
      "tenant_guard.start_import_dry_run(uuid, uuid)",
    ],
  ],
  [
    "Refused after finding the caller's monthly gift: the seeded card setup does not match it",
    [
      "public.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text)",
      "tenant_guard.set_recurring_pm(uuid, uuid, uuid, text, jsonb, integer, text)",
    ],
  ],
];

export const UNREACHED_OWN_CALLS = new Map(
  UNREACHED_BY_REASON.flatMap(([reason, signatures]) =>
    signatures.map((signature): [string, string] => [signature, reason]),
  ),
);
