import { randomUUID } from "node:crypto";

import { JSON_ARGUMENTS } from "./foreign-id-json";
import { seededRow } from "./foreign-id-organizations";
import type { Organization } from "./foreign-id-organizations";
import type { Json } from "@asym/database/types";

export const UNIQUE_VALUES =
  /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{32,}/g;

export type Parameter = { name: string; type: string; optional: boolean };

export type Routine = {
  schema: string;
  name: string;
  signature: string;
  parameters: Parameter[];
};

const NAMED_ROW = new Map<string, string | null>(
  Object.entries({
    after_agent_id: "authz.service_accounts",
    after_gift_id: "public.posted_gifts",
    agent_id: "authz.service_accounts",
    approval_id: "public.eve_action_approvals",
    artifact_id: "public.eve_replay_artifacts",
    asset_id: "public.media_assets",
    attempt_id: "public.site_domain_verification_attempts",
    attestation_id: "private.eve_launch_runtime_attestations",
    audit_event_id: "public.eve_audit_events",
    batch_id: "private.import_batches",
    batch_operation_id: "public.support_bulk_move_operations",
    candidates: "public.funds",
    case: "public.recurring_invoice_cases",
    case_id: "private.sealed_care_cases",
    claim_id: "public.workflow_work_claims",
    comment_id: "public.post_comments",
    contact_id: "public.support_contacts",
    contribution_id: "public.donations",
    conversation_id: "public.support_conversations",
    delivery_id: "public.email_send_logs",
    destination_inbox_id: "public.support_inboxes",
    doc_id: "public.site_releases:doc_id",
    donation_id: "public.donations",
    donor: "public.donors",
    donor_id: "public.donors",
    emergency_id: "own care emergency",
    entry_id: "public.eve_admin_memory_entries",
    event: "public.stripe_connect_events",
    expected_active_policy_id: "public.eve_model_policies",
    expected_dispatch_id:
      "public.email_inbound_messages:routing_failure_dispatch_id",
    expected_release_id: "public.site_releases",
    expected_page_release_id: "public.site_releases",
    expected_navigation_release_id: "public.site_releases",
    "web_studio_address_source.release_id": "address target",
    "withdraw_site_page_to.doc_id": "address source:doc_id",
    "withdraw_site_page_to.expected_release_id": "address source",
    target_release_id: "address target",
    "repair_site_address.path": "repaired address:path",
    "repair_site_address.revision": "private.site_address_receipts:request_key",
    "read_site_publish_result.request_key":
      "public.publish_intents:request_key",
    external_id: "public.external_identifiers:external_id",
    fund_id: "public.funds",
    gift_id: "public.posted_gifts",
    goal_id: "public.member_care_goals",
    group: "public.recurring_groups",
    hold_id: "public.staged_gift_holds",
    host: "public.site_domains:host",
    id: "public.payment_event_cases",
    identifier: "public.missionaries",
    import_id: "public.imports_migration_imports",
    inbound_email_id: "public.email_inbound_messages",
    inbox_id: "public.support_inboxes",
    intake_id: "private.sealed_care_intakes",
    invitation_id: "public.membership_invitations",
    launch_id: "public.eve_launch_records",
    legal_entity_id: "public.legal_entities",
    line: "public.recurring_lines",
    linked_id: "public.missionaries",
    linked_record_id: "public.donors",
    location_id: "public.locations",
    macro_id: "public.support_macros",
    manifest_id: "public.eve_launch_manifests",
    membership_id: "authz.memberships",
    ministry_assignment_id: "public.missionaries",
    missionary_id: "public.missionaries",
    navigation_doc_id: "public.site_releases:doc_id",
    navigation_referenced_fund_id: "public.funds",
    navigation_referenced_worker_id: "public.missionaries",
    next_default_view_id: "public.crm_table_named_views",
    notification_id: "public.eve_notification_records",
    page_doc_id: "public.site_releases:doc_id",
    parent_page_id: "public.site_releases:doc_id",
    page_version_id: "public.site_releases:doc_version_id",
    namespace_id: "public.imports_migration_source_namespaces",
    source_namespace_id: "public.imports_migration_source_namespaces",
    party_id: "public.parties",
    pair_id: "public.donor_merge_candidates",
    path: "public.site_releases:path",
    personnel_id: "public.missionaries",
    photo_asset_id: "public.media_assets",
    pledge_id: "public.donor_pledges",
    policy_hash: "public.eve_model_policies:policy_hash",
    policy_id: "public.eve_model_policies",
    post_id: "public.posts",
    posted_gift_id: "public.posted_gifts",
    profile_id: "public.profiles",
    public_id: "public.support_tickets:public_id",
    queue_id: "public.mission_control_queues",
    recent_id: "public.parties",
    referenced_fund_id: "public.funds",
    referenced_worker_id: "public.missionaries",
    release_id: "public.site_releases",
    requirement_id: "public.member_care_requirements",
    resend_of: "public.email_send_logs",
    resource_id: "public.workspace_resources",
    review_id: "private.sealed_care_emergency_reviews",
    revision_id: "public.ministry_profile_revisions",
    route_id: "public.support_inbound_routes",
    support_assignment_id: "private.field_support_assignments",
    rule_id: "public.mission_control_automation_rules",
    run_id: "public.eve_run_summaries",
    run_summary_id: "public.eve_run_summaries",
    session_id: "public.eve_session_ownership:session_id",
    setup: "public.recurring_pm_setups",
    setup_id: "private.support_address_setups",
    setup_intent_id: "public.recurring_pm_setups:setup_intent_id",
    site_id: "public.sites",
    source_code_id: "public.giving_source_codes",
    source_inbox_id: "public.support_inboxes",
    source_site: "public.sites",
    staged_gift_id: "public.staged_gifts",
    takes_from_inbox_id: "public.support_inboxes",
    target_id: "public.eve_replay_artifacts",
    task_id: "public.missionary_tasks",
    template_id: "public.email_templates",
    upload_id: "public.imports_migration_uploads",
    user_id: "public.profiles",
    view_id: "public.crm_table_named_views",
    worker_id: "public.missionaries",
    "admin_comment_authors.user_ids": "public.profiles",
    "admin_inbound_processing_issues.after_id": "first inbound email",
    "admin_unread_mail_reasons.inbound_email_ids": "failed inbound body",
    "create_support_inbox.user_ids": "public.profiles:user_id",
    "set_support_inbox_cover.user_ids": "public.profiles:user_id",
    "set_support_inbox_cover.expected_user_ids": "public.profiles:user_id",
    "set_support_agent.user_id": "public.profiles:user_id",
    "assign_support_conversation.expected_agent_id": "public.support_agents",
    "assign_support_conversation.assignee_agent_id": "public.support_agents",
    "confirm_accounting_connection.attempt_id":
      "private.accounting_connection_attempts",
    "consume_accounting_connection.state_sha256":
      "private.accounting_connection_attempts:state_sha256",
    "confirm_accounting_connection.candidate_id":
      "private.accounting_connection_candidates",
    "place_accounting_login.attempt_id":
      "private.accounting_connection_attempts",
    "place_accounting_login.login_sha256": null,
    "reject_accounting_connection.attempt_id":
      "private.accounting_connection_attempts",
    "stage_accounting_connection.attempt_id":
      "private.accounting_connection_attempts",
    "stage_accounting_connection.credential_key_id": null,
    "stage_accounting_connection.reachable_ids": null,
    "assignment_legal_entities.assignment_id": "caller membership",
    "close_monthly_follow_up.item": "monthly follow-up",
    "close_monthly_follow_up.last_seen_at": "monthly follow-up:last_seen_at",
    "release_import_legal_hold.hold_id": "standing legal hold",
    "crm_donor_giving_keys.after_id": "public.donors",
    "crm_donors_by_giving.after_id": "public.donors",
    "missionary_partner_kinds.donor_ids": "public.donors",
    "crm_duplicate_pairs.after_id": "public.donor_merge_candidates",
    "missionary_own_pledge_rows.after_id": "first pledge",
    "missionary_task_command.expected_version":
      "public.missionary_tasks:row_version",
    "missionary_task_receipt.command_id": "task receipt:idempotency_key",
    "missionary_task_sort_key.after_id": "other task",
    "missionary_task_sort_key.before_id": "other task",
    "start_field_accounts.readiness_sha256":
      "private.field_account_readiness_manifests:readiness_sha256",
    "start_field_accounts.readiness_id":
      "private.field_account_readiness_manifests",
    "read_field_account_start.command_id":
      "private.field_account_starts:command_id",
    "read_field_account_opening_corrections.after_id": "public.posted_gifts",
    "correct_field_account_opening.reviewed_sha256":
      "private.field_account_opening_successors:reviewed_sha256",
    "close_field_account_cycle.reviewed_sha256":
      "private.field_account_closes:reviewed_sha256",
    "read_field_account_integrity.before":
      "private.field_account_integrity_cases",
    "repair_field_account_integrity_case.case_id":
      "private.field_account_integrity_cases",
    "read_field_record_list.before": "private.field_support_participants",
    "record_field_record_results.reviewed_sha256":
      "private.field_records_impacts:reviewed_sha256",
    "release_field_records_hold.hold_id": "private.field_records_holds",
    "continue_field_account_opening_shadow.shadow_id":
      "private.field_account_opening_shadows",
    "read_field_account_opening_shadow.after_id": "private.field_accounts",
    "start_field_account_opening_shadow.manifest_id":
      "private.field_account_opening_manifests",
    "read_field_account_close.after": "private.field_accounts",
    "read_field_support_assignments.before":
      "private.field_support_assignments",
    "read_field_support_people.before":
      "private.field_support_participants:party_id",
    "read_field_support_people.support_id": "private.field_support_assignments",
    "read_field_support_sources.after_id": "public.funds",
    "read_field_support_updates.support_id":
      "private.field_support_assignments",
    "save_field_support_updates.support_id":
      "private.field_support_assignments",
    "confirm_reply_mailbox_check.check_id": "private.reply_mailbox_checks",
    "accept_reply_route_check.check_id": "private.reply_route_checks",
    "accept_reply_route_check.monitored_by": "staff membership:user_id",
    "read_reply_route_check.setup_id": "private.reply_route_checks:setup_id",
    "request_reply_route_check.setup_id": "private.reply_route_checks:setup_id",
    "request_reply_route_check.test_mailbox_id": "private.reply_destinations",
    "read_offered_resources.after_id": "public.workspace_resources",
    "read_workspace_resources.after_id": "public.workspace_resources",
    "create_crm_person.operation_id": null,
    "create_crm_household.operation_id": null,
    "create_crm_organization.operation_id": null,
    "update_crm_household.household_id": "public.households",
    "add_crm_household_member.household_id": "public.households",
    "add_crm_household_member.person_id": "public.parties",
    "end_crm_household_member.membership_id": "public.household_members",
    "update_crm_organization.organization_id": "public.org_profiles",
    "add_crm_organization_contact.organization_id": "public.org_profiles",
    "add_crm_organization_contact.person_id": "public.parties",
    "end_crm_organization_contact.contact_id": "public.org_contacts",
    "set_crm_party_kind.party_ids": "public.parties",
    "record_data_import_value.option_id": null,
    "record_data_import_file.file_id": null,
    "read_data_imports.started_by":
      "public.imports_migration_imports:created_by",
    "resolve_donor_account_name.label": "private.donor_account_names:label",
    "resume_recurring_gift.group": "paused gift",
    "sealed_care_case_log.before_id": "private.sealed_care_log",
    "save_expense_program.reviewer_id": "colleague membership",
    "close_expense_draft.claim_id": "private.expense_claims",
    "decide_expense_claim.submission_id": "private.expense_submissions",
    "record_expense_card_payment.claim_id": "private.expense_claims",
    "record_expense_card_payment.submission_id": "private.expense_submissions",
    "prepare_reimbursement_package.obligation_ids":
      "private.reimbursement_obligations",
    "read_reimbursement_packages.before":
      "later private.reimbursement_packages",
    "read_reimbursement_packages.package_id": "private.reimbursement_packages",
    "read_reimbursements.before": "private.reimbursement_obligations",
    "read_reimbursements.with_amount_id": "private.reimbursement_obligations",
    "record_reimbursement_payment.record_id":
      "private.external_payment_occurrences",
    "release_reimbursement_package.package_id":
      "later private.reimbursement_packages",
    "read_own_expenses.before": "private.expense_claims",
    "read_submitted_expenses.before": "private.expense_submissions",
    "save_expense_claim.claim_id": "private.expense_claims",
    "save_expense_claim.support_id": "private.field_support_assignments",
    "prepare_field_account_readiness.manifest_id":
      "private.field_account_opening_manifests",
    "prepare_field_account_readiness.shadow_id":
      "private.field_account_opening_shadows",
    "submit_expense_claim.claim_id": "private.expense_claims",
    "search_support_tickets.after_id": "first ticket",
    "search_support_tickets.queue_id": null,
    "set_assignment_legal_entity.membership_id": "colleague membership",
    "set_card_fee_setting.expected_revision":
      "public.tenant_fee_cover_config:revision",
    "set_eve_notification_recipient.profile_id": "operator profile",
    "set_gift_line_deductibility.line_id": "public.donation_intake_lines",
    "set_sealed_care_participant.user_id": "care colleague profile:user_id",
    "sealed_care_intakes.before_id": "private.sealed_care_intakes",
    "set_sealed_care_receiver.user_id": "care colleague profile:user_id",
    "support_admit_reply.draft_id": "private.support_reply_sends",
    "support_admit_reply.reviewed_sha256":
      "private.support_reply_sends:reviewed_sha256",
    "support_admit_reply.revision":
      "private.support_reply_sends:draft_revision",
    "support_prepare_reply.draft_id": "private.support_reply_sends",
    "support_prepare_reply.reviewed_sha256":
      "private.support_reply_sends:reviewed_sha256",
    "support_prepare_reply.revision":
      "private.support_reply_sends:draft_revision",
    "support_save_reply_draft.answers_message_id": "public.support_messages",
    "support_save_reply_draft.draft_id": "private.support_reply_drafts",
    "support_save_reply_draft.revision":
      "private.support_reply_drafts:revision",
    "support_conversation_was_transferred.conversation_id":
      "private.sealed_care_intakes:conversation_id",
    "set_organization_fund_code.fund_id": "closed fund",
    "staff_contribution_list.after_id": "public.donations",
    "staff_contribution_list.donation_ids": "posted donation",
    "staff_contribution_list.fund_ids": "worker fund",
    "staff_contribution_list.search_donor_ids": "public.donors",
    "staff_donor_intake_gifts.donation_ids": null,
    "staff_donor_legacy_gifts.after_id": "first legacy gift",
    "staff_gift_command_history.donation_id": "posted donation",
    "staff_gift_list.after_id": "public.donations",
    "staff_gift_list.donation_ids": "posted donation",
    "staff_gift_list.fund_ids": "worker fund",
    "staff_gift_list.search_donor_ids": "public.donors",
    "staff_gift_receipt_attempt.attempt_id": "receipt resend",
    "staff_gift_receipt_attempt.parent_id": "receipt delivery",
    "staff_update_readers.after_id": "public.donors",
    "staff_worker_legacy_gifts.after_id": "first legacy gift",
    "staff_worker_legacy_gifts.donation_ids": "legacy gift",
    "take_over_sealed_care_case.case_id": "care case without a lead",
    "unassigned_support_conversations.after_id": "public.support_conversations",
    "web_studio_release_fund_unavailable.release_id": "closed fund page",
    "withdraw_ministry_update.post_id": "approved update",
    "abandon_cms_media_upload.operation_id":
      "private.cms_media_intakes:operation_id",
    "cms_media_uploads.operation_id": "private.cms_media_intakes:operation_id",
    "cms_media_uploads.asset_id": "website upload",
    "admit_care_media_finalize.asset_id": "care image",
    "admit_public_media.asset_id": "approved photo",
    "approved_profile_photo_uses.asset_id": "approved photo",
    "delete_media_asset.asset_id": "unused photo",
    "donor_own_refund_entry_count.posted_gift_ids": "adjusted gift",
    "media_asset_candidates.asset_id": "missionary photo",
    "media_in_readable_update.asset_id": "missionary photo",
    "media_use_is_live.post_id": "approved update",
    "missionary_own_legacy_adjustments.donation_ids": "legacy gift",
    "post_comment_authors.post_id": "approved update",
    "post_comments_for_reader.post_id": "approved update",
    "posted_gift_effective_lines_for_staff.fund_id": "worker fund",
    "read_public_old_address.path": "former address:path",
    "read_public_page_trail.path": "nested page:path",
    "web_studio_links_to_page.hrefs": "former address:path",
    "web_studio_page_links.paths": "former address:path",
    "read_public_project_frame.path": "project page:path",
    "read_public_project_frame.release_id": "project page",
    "read_public_worker_frame.path": "worker page:path",
    "read_public_worker_frame.release_id": "worker page",
    "request_receipt_resend.donation_id": "posted donation",
    "request_receipt_resend.resend_of": "receipt delivery",
    "request_receipt_resend.staged_gift_id": "posted staged gift",
    "resolve_external_identifier.source": "public.external_identifiers:source",
    "resolve_signed_in_media_access.asset_id": "approved photo",
    "staff_filtered_contributions.fund_ids": "worker fund",
    "staff_posted_contribution_rows.donation_ids": "posted donation",
    "staff_posted_lines_page.fund_id": "worker fund",
    "staff_receipt_file_projection.contribution_id": "posted donation",
    "authorize_receipt_resend.delivery_id": "receipt delivery",
    "authorize_receipt_resend.identifier": "receipt delivery:idempotency_key",
    "clear_eve_retention_hold.hold_id": "public.eve_retention_holds",
    "decide_contribution_change_request.request_id":
      "public.contribution_correction_requests",
    "decide_reviewed_gift_change.request_id":
      "public.contribution_correction_requests",
    "decide_follower_request.request_id": "public.follower_requests",
    "allow_agent_connection.request_id": "authz.agent_authorization_requests",
    "check_agent_client.request_id": "authz.agent_authorization_requests",
    "end_agent_connection.connection_id": "authz.agent_connections",
    "refuse_agent_connection.request_id": "authz.agent_authorization_requests",
    "start_agent_connection.address": "public.sites:primary_domain",
    "start_agent_connection.client_id": null,
    "end_program_connections.client_id": "authz.agent_connections:client_id",
    "issue_operator_handoff.target_id": "public.membership_invitations",
    "preview_posted_gift_change.request_id":
      "public.contribution_correction_requests",
    "operator_handoff_target.target_id": "public.membership_invitations",
    "run_local_giving_reconciliation.after": "public.donations",
    "support_finish_inbound_dispatch.request_id":
      "public.workflow_dispatch_requests",
    "support_retry_inbound_body.inbound_email_id": "failed inbound body",
    "support_retry_inbound_body.expected_dispatch_id":
      "failed inbound body:initial_dispatch_request_id",
    "update_pdf_template.template_id": "public.pdf_templates",
    "archive_pdf_template.template_id": "public.pdf_templates",
    "worker_records.assignment_id": "public.missionaries",
    "admit_donor_avatar_finalize.asset_id": "donor photo",
    "read_data_import_header.import_id": "import with a read file",
    "read_data_import_header.upload_id": "read import file",
    "change_remembered_mapping.mapping_id":
      "public.imports_migration_remembered_mappings:id",
    "record_data_import_value.import_id": "import with a read file",
    "read_data_import_first_rows.import_id": "import with a read file",
    "read_data_import_first_rows.upload_id": "read import file",
    "admit_own_media_finalize.asset_id": "missionary photo",
    "confirm_bank_evidence.bank_account_id": "private.tenant_bank_accounts:id",
    "confirm_bank_evidence.replaces_observation_id":
      "private.bank_evidence_observations:observation_id",
    "check_bank_statement.bank_account_id": "private.tenant_bank_accounts:id",
    "check_bank_statement.file_id": "bank file to import",
    "check_bank_statement.replaces_statement_id":
      "live bank statement:statement_id",
    "import_bank_statement.bank_account_id": "private.tenant_bank_accounts:id",
    "import_bank_statement.file_id": "bank file to import",
    "import_bank_statement.replaces_statement_id":
      "live bank statement:statement_id",
    "keep_opening_file.file_id": "kept opening file",
    "open_opening_file.file_id": "kept opening file",
    "pending_opening_file.file_id": "opening file to keep",
    "open_bank_statement_file.file_id": "kept bank file",
    "add_sealed_care_file.file_id": "case file to add",
    "open_sealed_care_file.file_id": "private.sealed_care_files:file_id",
    "pending_sealed_care_file.file_id": "case file to add",
    "sealed_care_case_files.before_id": "private.sealed_care_files:file_id",
    "pending_bank_statement_file.file_id": "bank file to import",
    "read_bank_evidence.bank_account_id": "private.tenant_bank_accounts:id",
    "accept_bank_evidence_change.reconciliation_id":
      "private.bank_reconciliations",
    "accept_bank_evidence_change.changes_sha256":
      "private.accounting_closes:content_sha256",
    "read_bank_evidence_changes.reconciliation_id":
      "private.bank_reconciliations",
    "change_bank_matches.reconciliation_id": "private.bank_reconciliations",
    "change_bank_matches.undo": "private.bank_reconciliation_members:group_id",
    "link_bank_ledger.bank_account_id": "private.tenant_bank_accounts:id",
    "link_payout_destination.bank_account_id":
      "private.tenant_bank_accounts:id",
    "link_payout_destination.destination_id":
      "private.payout_destination_links:destination_id",
    "link_payout_destination.settlement_account_id":
      "private.settlement_accounts:id",
    "link_bank_ledger.chart_entry_id": "private.accounting_accounts:account_id",
    "read_bank_reconciliation.reconciliation_id":
      "private.bank_reconciliations",
    "read_bank_reconciliation_list.reconciliation_id":
      "private.bank_reconciliations",
    "read_finished_bank_reconciliation.reconciliation_id":
      "private.bank_reconciliations",
    "save_bank_reconciliation.bank_account_id":
      "private.tenant_bank_accounts:id",
    "save_bank_reconciliation.reconciliation_id":
      "private.bank_reconciliations",
    "settle_bank_reconciliation.reconciliation_id":
      "private.bank_reconciliations",
    "read_bank_evidence.before_observation_id":
      "private.bank_evidence_observations:observation_id",
    "read_bank_evidence.statement_id": "live bank statement:statement_id",
    "read_payout.payout_id": "private.processor_payouts:payout_id",
    "read_payouts.before_payout_id": "private.processor_payouts:payout_id",
    "withdraw_bank_evidence.observation_id":
      "private.bank_evidence_observations:observation_id",
    "withdraw_bank_statement.statement_id": "live bank statement:statement_id",
    "change_accounting_account.chart_entry_id":
      "private.accounting_accounts:account_id",
    "change_accounting_period.period_start":
      "private.accounting_period_changes:period_start",
    "check_accounting_books.after_entry_id": "private.accounting_entries",
    "confirm_accounting_book_check.result_sha256":
      "private.accounting_book_checks:content_sha256",
    "hard_close_accounting_period.period_start":
      "private.accounting_period_changes:period_start",
    "hard_close_accounting_period.view_sha256":
      "private.accounting_closes:content_sha256",
    "read_accounting_close.period_start":
      "private.accounting_period_changes:period_start",
    "create_accounting_release.review_sha256":
      "private.accounting_releases:review_sha256",
    "read_accounting_cost_review.after_cost_id": "cost of the processor",
    "read_accounting_payout_review.after_fact_id": "payout that left",
    "read_accounting_refund_review.after_refund_id": "recorded refund",
    "read_accounting_release.release_id": "private.accounting_releases",
    "read_accounting_release_review.after_posted_gift_id":
      "public.posted_gifts",
    "settle_payout.review_sha256": "private.accounting_releases:review_sha256",
    "read_accounting_entries.after_entry_id": "private.accounting_entries",
    "read_accounting_entries.chart_entry_id":
      "private.accounting_accounts:account_id",
    "read_accounting_entries.fund_id": "public.funds",
    "read_accounting_entries.period_start":
      "private.accounting_entries:entry_date",
    "read_accounting_entry.entry_id": "private.accounting_entries",
    "read_accounting_restrictions.fund_id": "public.funds",
    "read_restriction_evidence.after_entry_id": "private.accounting_entries",
    "read_restriction_evidence.fund_id": "public.funds",
    "review_restriction_evidence.evidence_entry_id":
      "private.accounting_entries",
    "review_restriction_evidence.fund_id": "public.funds",
    "read_accounting_report.first_month":
      "private.accounting_entries:entry_date",
    "read_accounting_report.last_month":
      "private.accounting_entries:entry_date",
    "read_accounting_report_gaps.last_month":
      "private.accounting_entries:entry_date",
    "read_accounting_report_lines.after_entry_id": "private.accounting_entries",
    "read_accounting_report_lines.chart_entry_id":
      "private.accounting_accounts:account_id",
    "read_accounting_report_lines.fund_id": "public.funds",
    "read_accounting_report_lines.last_month":
      "private.accounting_entries:entry_date",
    "read_accounting_report_lines.mark_entry_id": "private.accounting_entries",
    "change_membership_role.expected_updated_at": "staff membership:updated_at",
    "change_membership_role.membership_id": "staff membership",
    "confirm_worker_security_level.expected_level": "new worker:security_level",
    "confirm_worker_security_level.expected_source":
      "new worker:security_level_source",
    "confirm_worker_security_level.party_id": "new worker",
    "invite_worker.legal_entity_id": null,
    "invite_worker.party_id": "new worker",
    "save_check_in_draft.expected_revision": "private.check_in_drafts:revision",
    "save_ministry_update.expected_updated_at": "public.posts:updated_at",
    "save_support_address_setup.path": null,
    "set_agent_rights.expected_updated_at": "authz.service_accounts:updated_at",
    "set_donor_avatar.asset_id": "donor photo",
    "submit_ministry_update.expected_updated_at": "public.posts:updated_at",
    "set_publication_policy.path": null,
    "submit_profile_revision.photo_asset_id": "missionary photo",
    "support_create_ticket.public_id": null,
    "support_create_ticket.queue_id": null,
    "commit_import.digest": "private.import_batches:digest",
    "approve_and_post_staged_gift.expected_updated_at":
      "public.staged_gifts:updated_at",
    "relink_staged_gift_donor.expected_updated_at":
      "public.staged_gifts:updated_at",
    "record_board_designation.designation_id":
      "private.accounting_board_designations:designation_id",
    "review_staged_gift_allocations.expected_updated_at":
      "public.staged_gifts:updated_at",
  }),
);

const NEW_ROW_ID = new Map(
  Object.entries({
    audit_id: "public.eve_audit_events",
    decision_id: "public.eve_policy_decisions",
    override_id: "public.eve_budget_emergency_overrides",
    "abandon_native_books.command_id":
      "private.accounting_native_decisions:command_id",
    "add_bank_account.command_id": "private.tenant_bank_accounts:id",
    "activate_accounting_fund_mapping.command_id":
      "private.accounting_mapping_versions:command_id",
    "add_partner.idempotency_key": "public.crm_command_logs:idempotency_key",
    "add_partner.request_id": "public.crm_command_logs:request_id",
    "apply_posted_gift_item.command": "private.posted_item_commands:command_id",
    "apply_reviewed_gift_item.command":
      "private.posted_item_commands:command_id",
    "approve_native_books.command_id":
      "private.accounting_native_decisions:command_id",
    "change_accounting_account.command_id":
      "private.accounting_account_commands:command_id",
    "confirm_bank_evidence.command_id":
      "private.bank_evidence_observations:observation_id",
    "import_bank_statement.command_id": "private.bank_statements:statement_id",
    "accept_bank_evidence_change.command_id":
      "private.bank_evidence_exceptions:command_id",
    "change_bank_matches.command_id": "private.bank_reconciliations:command_id",
    "link_bank_ledger.command_id": "private.bank_ledger_links:command_id",
    "link_payout_destination.command_id":
      "private.payout_destination_links:command_id",
    "save_bank_reconciliation.command_id":
      "private.bank_reconciliations:command_id",
    "settle_bank_reconciliation.command_id":
      "private.bank_reconciliation_events:command_id",
    "withdraw_bank_evidence.command_id":
      "private.bank_evidence_observations:observation_id",
    "withdraw_bank_statement.command_id":
      "private.bank_statement_withdrawals:command_id",
    "change_accounting_period.command_id":
      "private.accounting_period_changes:command_id",
    "check_accounting_books.command_id":
      "private.accounting_book_check_parts:command_id",
    "confirm_accounting_book_check.command_id":
      "private.accounting_book_checks:command_id",
    "hard_close_accounting_period.command_id":
      "private.accounting_period_changes:command_id",
    "confirm_accounting_connection.command_id":
      "private.accounting_destination_connections:command_id",
    "post_accounting_entry.command_id": "private.accounting_entries:command_id",
    "post_fund_transfer.command_id": "private.accounting_entries:command_id",
    "post_restriction_release.command_id":
      "private.accounting_entries:command_id",
    "review_restriction_evidence.command_id":
      "private.accounting_release_reviews:command_id",
    "confirm_accounting_policy.command_id":
      "private.accounting_policy_versions:command_id",
    "correct_posted_gift.command": "public.posted_gift_successors:command_id",
    "create_accounting_release.command_id":
      "private.accounting_releases:command_id",
    "settle_payout.command_id": "private.accounting_releases:command_id",
    "create_field_support_assignment.command_id":
      "private.field_support_assignments:command_id",
    "set_field_support_source.command_id":
      "private.field_support_sources:command_id",
    "create_crm_note.idempotency_key": "public.crm_notes:idempotency_key",
    "create_ministry_update.create_key":
      "private.ministry_update_create_keys:create_key",
    "decide_accounting_donor_terms.command_id":
      "private.accounting_terms_decisions:command_id",
    "decide_accounting_placed_gifts.command_id":
      "private.accounting_terms_decisions:command_id",
    "create_crm_note.request_id": "public.crm_command_logs:request_id",
    "disable_workspace_guide.command_id":
      "public.workspace_guide_disables:command_id",
    "issue_import_upload.request_id": "private.import_batches:request_id",
    "make_agent.agent_id": "authz.service_accounts",
    "start_agent_connection.request_id": "authz.agent_authorization_requests",
    "missionary_task_command.command_id":
      "public.crm_command_logs:idempotency_key",
    "missionary_task_command.request_id": "public.crm_command_logs:request_id",
    "prepare_native_books.command_id":
      "private.accounting_native_preparations:command_id",
    "publish_workspace_guide.command_id":
      "public.workspace_guide_releases:command_id",
    "record_board_designation.command_id":
      "private.accounting_board_designations:command_id",
    "publish_workspace_resource.command_id":
      "public.workspace_resource_publications:command_id",
    "record_missionary_partner_activity.idempotency_key":
      "public.crm_command_logs:idempotency_key",
    "repair_site_address.request_key":
      "private.site_address_receipts:request_key",
    "request_site_publish.request_key": "public.publish_intents:request_key",
    "request_contribution_change.key":
      "public.contribution_correction_requests:request_command_id",
    "request_reviewed_gift_change.command":
      "public.contribution_correction_requests:request_command_id",
    "request_gift_refund.command":
      "private.posted_refund_reservations:command_id",
    "assign_support_conversation.request_id": "public.support_assignments",
    "cancel_support_address_setup.request_id":
      "private.support_address_requests",
    "create_support_inbox.request_id": "public.support_audit_log",
    "record_support_request.request_id": "public.support_audit_log",
    "register_support_address_setup.request_id":
      "private.support_address_requests",
    "save_support_address_setup.request_id": "private.support_address_requests",
    "set_support_agent.request_id": "public.support_audit_log",
    "set_support_inbox_cover.request_id": "public.support_audit_log",
    "save_check_in_draft.operation_id": "private.check_in_drafts:operation_id",
    "save_expense_program.command_id":
      "private.expense_program_versions:command_id",
    "close_expense_draft.command_id":
      "private.expense_draft_closures:command_id",
    "decide_expense_claim.command_id": "private.expense_decisions:command_id",
    "record_expense_card_payment.command_id":
      "private.expense_decisions:command_id",
    "prepare_reimbursement_package.command_id":
      "private.reimbursement_packages:command_id",
    "record_reimbursement_payment.command_id":
      "private.external_payment_occurrences:command_id",
    "release_reimbursement_package.command_id":
      "private.reimbursement_execution_claims:command_id",
    "save_expense_claim.command_id":
      "private.expense_claim_versions:command_id",
    "submit_expense_claim.command_id": "private.expense_submissions:command_id",
    "close_field_account_cycle.command_id":
      "private.field_account_closes:command_id",
    "correct_field_account_opening.command_id":
      "private.field_account_opening_successors:command_id",
    "choose_field_account_cadence.command_id":
      "private.field_account_cadences:command_id",
    "repair_field_account_integrity_case.command_id":
      "repaired integrity case:command_id",
    "save_field_account_opening.command_id":
      "private.field_account_opening_manifests:command_id",
    "prepare_field_account_readiness.command_id":
      "private.field_account_readiness_manifests:command_id",
    "start_field_accounts.command_id":
      "private.field_account_starts:command_id",
    "start_field_account_opening_shadow.command_id":
      "private.field_account_opening_shadows:command_id",
    "save_field_records_period.command_id":
      "private.field_records_choices:command_id",
    "place_field_records_hold.command_id":
      "private.field_records_holds:command_id",
    "release_field_records_hold.command_id":
      "private.field_records_hold_releases:command_id",
    "record_field_record_results.command_id":
      "private.field_records_impacts:command_id",
    "save_field_account_publication.command_id":
      "private.field_account_publications:command_id",
    "save_field_support_person.command_id":
      "private.field_support_participants:command_id",
    "save_field_support_updates.command_id":
      "private.field_support_update_choices:command_id",
    "request_reply_mailbox_check.request_id": "private.reply_mailbox_checks",
    "request_reply_route_check.request_id": "private.reply_route_checks",
    "save_workspace_guide_draft.command_id":
      "public.workspace_guides:draft_command_id",
    "save_workspace_resource_draft.command_id":
      "public.workspace_resources:draft_command_id",
    "start_accounting_setup.command_id":
      "public.accounting_roots:start_command_id",
    "withdraw_workspace_resource.command_id":
      "public.workspace_resource_withdrawals:command_id",
    "start_cms_media_upload.operation_id":
      "private.cms_media_intakes:operation_id",
    "start_data_import.operation_id": "public.imports_migration_imports:id",
    "start_data_import_upload.operation_id":
      "public.imports_migration_uploads:operation_id",
    "request_data_import_file_read.operation_id":
      "public.imports_migration_uploads:read_operation_id",
    "open_data_import_plan.operation_id":
      "public.imports_migration_plan_revisions:operation_id",
    "record_data_import_file.operation_id":
      "public.imports_migration_import_steps:operation_id",
    "record_data_import_columns.operation_id":
      "public.imports_migration_import_steps:operation_id",
    "set_data_import_column_clear.operation_id":
      "public.imports_migration_import_steps:operation_id",
    "set_data_import_column_mode.operation_id":
      "public.imports_migration_import_steps:operation_id",
    "finish_data_import_plan.operation_id":
      "public.imports_migration_import_steps:operation_id",
    "request_data_import_plan.operation_id":
      "public.imports_migration_import_steps:operation_id",
    "confirm_data_import.operation_id":
      "public.imports_migration_import_steps:operation_id",
    "end_data_import.operation_id":
      "public.imports_migration_import_steps:operation_id",
    "record_data_import_value.operation_id":
      "public.imports_migration_import_steps:operation_id",
    "discard_data_import.operation_id":
      "public.imports_migration_import_steps:operation_id",
    "resume_data_import.operation_id":
      "public.imports_migration_import_steps:operation_id",
    "change_remembered_mapping.operation_id":
      "public.imports_migration_remembered_activity:operation_id",
    "rename_data_import.operation_id":
      "public.imports_migration_import_activity:operation_id",
    "place_import_legal_hold.operation_id":
      "public.imports_migration_legal_holds:id",
    "release_import_legal_hold.operation_id":
      "public.imports_migration_legal_hold_releases:operation_id",
  }),
);

const CALLER_KEYS = new Set([
  "command",
  "correlation_id",
  "idempotency_key",
  "issuance_key",
  "key",
  "request_id",
]);

const NOT_A_ROW_ID = new Set([
  "action_id",
  "gate_id",
  "pinned_action_id",
  "pm_id",
  "scope_id",
  "table_id",
  "tax_id",
]);

const unprefixed = (parameter: Parameter) => parameter.name.replace(/^p_/, "");

const bare = (parameter: Parameter) =>
  unprefixed(parameter).replace(/_ids$/, "_id");

const isJson = (parameter: Parameter) => parameter.type.startsWith("json");

export const jsonArgumentKey = (routine: Routine, parameter: Parameter) =>
  `${routine.name.replace(/^platform_/, "").replace(/_for_session$/, "")}.${unprefixed(parameter)}`;

const jsonArgument = (routine: Routine, parameter: Parameter) =>
  isJson(parameter)
    ? JSON_ARGUMENTS.get(jsonArgumentKey(routine, parameter))
    : undefined;

export const jsonParameters = (routine: Routine) =>
  routine.parameters.filter(isJson);

const isTenant = (parameter: Parameter) =>
  ["tenant", "tenant_id", "target_tenant"].includes(bare(parameter));

export function namedRow(routine: Routine, parameter: Parameter) {
  const name = bare(parameter);
  const specific = `${routine.name}.${unprefixed(parameter)}`;
  const created = NEW_ROW_ID.get(specific) ?? NEW_ROW_ID.get(name);
  let target = created ?? NAMED_ROW.get(specific);

  if (
    target === undefined &&
    /^(uuid|text)/.test(parameter.type) &&
    !CALLER_KEYS.has(name)
  ) {
    target = NAMED_ROW.get(name);
  }

  if (target === undefined || target === null) {
    return null;
  }

  const [table = "", column = "id"] = target.split(":");

  return { table, column, isNew: created !== undefined };
}

export function unmappedParameters(routine: Routine) {
  return routine.parameters.filter((parameter) => {
    const name = bare(parameter);

    const identifies =
      parameter.type.startsWith("uuid") ||
      (parameter.type.startsWith("text") && /(^|_)id$/.test(name));

    return (
      identifies &&
      !isTenant(parameter) &&
      !CALLER_KEYS.has(name) &&
      !NOT_A_ROW_ID.has(name) &&
      !NAMED_ROW.has(`${routine.name}.${unprefixed(parameter)}`) &&
      namedRow(routine, parameter) === null
    );
  });
}

const today = () => new Date().toISOString().slice(0, 10);

const thisYear = () => new Date().getUTCFullYear();

function firstOfNextMonth() {
  const now = new Date();

  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
    .toISOString()
    .slice(0, 10);
}

const DAY = 86_400_000;

export function waitForOneDay(now: number, needed: number) {
  const left = DAY - (now % DAY);

  return left > needed ? 0 : left + 1000;
}

const VALUES_AT_THE_CALL = new Map<string, () => Json>(
  Object.entries({
    "confirm_accounting_connection.first_day": firstOfNextMonth,
    "donor_annual_activity.year": thisYear,
    "missionary_giving_summary.month": today,
    "missionary_supporter_summary.month": today,
    "pause_recurring_gift.starts_on": today,
    "record_support_request.received_on": today,
    "place_field_records_hold.review_on": firstOfNextMonth,
    "resume_recurring_gift.ends_on": today,
    "save_expense_program.starts_on": firstOfNextMonth,
    "skip_recurring_gift.date": firstOfNextMonth,
  }),
);

const VALUES = new Map<string, Json>(
  Object.entries({
    action: "retry",
    batch_key: "sweep-batch-key-0001",
    byte_size: 1024,
    column: "name",
    content_hash: "a".repeat(64),
    decision: "approve",
    default_reach: "listed",
    digest: "a".repeat(64),
    doc_kind: "page",
    email: "sweep-invited@example.test",
    environment: "production",
    expected_level: "standard",
    kind: "body",
    lat: 10,
    limit: 25,
    linked_record_type: "donor",
    lng: 10,
    locale: "en",
    mime_type: "image/png",
    mode: "review",
    offset: 0,
    path: "update",
    phase: "apply",
    page_slug: "sweep-page",
    priority: "normal",
    reason: "Recorded by the foreign ID sweep",
    reach: "listed",
    request_key: "sweep-request-key-0001",
    "request_site_publish.request_fingerprint": "a".repeat(64),
    "read_site_publish_result.request_fingerprint": null,
    "read_site_publish_result.withdrawal": false,
    role: "staff",
    search: "donor",
    security_level: "standard",
    slice: "donors",
    source: "sweep-import",
    source_family: "posted_contributions",
    source_surface: "contribution_hub",
    staff_role: "finance",
    status: "active",
    table_id: "crm.giftHistory",
    take: 100,
    target: "fund",
    term: "donor",
    visibility: "standard",
    action_id: "engineering.review_artifact.write",
    activity_type: "check_in",
    artifact_kind: "replay",
    category: "preference",
    channel: "email",
    from: "2000-01-01",
    hold_type: "legal",
    minimum_severity: "high",
    purpose: "care-note",
    scope: "recipient",
    surfaces: ["website"],
    target_key: "sweep-target",
    to_exclusive: "2100-01-01",
    "add_partner.frequency": "Monthly",
    "add_partner.type": "Individual",
    "list_agents.after_is_active": true,
    "list_agents.after_made_at": "2100-01-01",
    "make_agent.capabilities": ["accounting.view"],
    "make_agent.expires_at": "2100-01-01",
    "start_agent_connection.capabilities": ["accounting.view"],
    "start_agent_connection.challenge": "A".repeat(43),
    "start_agent_connection.client_id": "https://client.example/metadata",
    "start_agent_connection.redirect_uri": "https://client.example/callback",
    "set_agent_rights.capabilities": ["accounting.view"],
    "set_agent_rights.expires_at": "2100-01-01",
    "apply_posted_gift_item.action": "fund_correction",
    "apply_posted_gift_item.revision": 0,
    "apply_reviewed_gift_item.action": "fund_correction",
    "apply_reviewed_gift_item.revision": 0,
    "authorize_receipt_resend.kind": "provider_case",
    "authorize_receipt_resend.reference": "sweep-case-0001",
    "apply_eve_budget_emergency_override.expires_at": new Date(
      Date.now() + 3_600_000,
    ).toISOString(),
    "apply_eve_budget_emergency_override.scope_id": "specialist-delegation",
    "apply_eve_budget_emergency_override.scope_type": "dynamic_workflow",
    "add_bank_account.currency": "usd",
    "add_bank_account.label": "Main checking",
    "add_bank_account.last4": "4417",
    "check_bank_statement.file_sha256": "a".repeat(64),
    "check_bank_statement.left_out": [],
    "keep_opening_file.label": "Schedule of restrictions",
    "keep_opening_file.shows": "accountant_schedule",
    "start_cms_media_upload.sha256": "a".repeat(64),
    "record_cms_picture_use.action": "save",
    "record_cms_picture_use.expected_revision": 1,
    "record_cms_picture_use.last_day": null,
    "record_cms_picture_use.reason": null,
    "record_cms_picture_use.source": "licensed",
    "record_cms_picture_use.safety": "no",
    "start_opening_file.byte_size": 1024,
    "start_opening_file.content_type": "application/pdf",
    "start_opening_file.file_name": "opening-evidence.pdf",
    "start_bank_statement_file.byte_size": 1024,
    "start_bank_statement_file.content_type": "text/csv",
    "start_bank_statement_file.file_name": "bank-statement.csv",
    "add_sealed_care_file.file_name": "letter.pdf",
    "start_sealed_care_file.byte_size": 1024,
    "start_sealed_care_file.content_type": "application/pdf",
    "start_sealed_care_file.file_name": "case-file",
    "confirm_bank_evidence.amount_minor": 5000,
    "confirm_bank_evidence.bank_date": "2026-02-15",
    "confirm_bank_evidence.direction": "money_in",
    "finish_data_import_upload.file_sha256": "a".repeat(64),
    "finish_data_import_upload.generation": "1",
    "import_bank_statement.accepts_changes": false,
    "import_bank_statement.file_byte_size": 1024,
    "import_bank_statement.left_out": [],
    "import_bank_statement.comparison_sha256": "a".repeat(64),
    "import_bank_statement.file_sha256": "a".repeat(64),
    "read_bank_evidence.before_date": "2026-02-15",
    "read_bank_evidence.limit": 50,
    "read_payout.after": null,
    "read_payout.limit": 50,
    "read_payouts.before_created_at": "2100-01-01",
    "read_payouts.limit": 50,
    "read_bank_reconciliation_list.amount": null,
    "read_bank_reconciliation_list.from": null,
    "read_bank_reconciliation_list.limit": 50,
    "read_bank_reconciliation_list.list": "books",
    "read_bank_reconciliation_list.offset": 0,
    "read_bank_reconciliation_list.only_open": false,
    "read_bank_reconciliation_list.to": null,
    "read_finished_bank_reconciliation.limit": 50,
    "read_finished_bank_reconciliation.offset": 0,
    "read_finished_bank_reconciliation.sequence": 1,
    "accept_bank_evidence_change.expected_revision": 1,
    "save_bank_reconciliation.expected_revision": 1,
    "settle_bank_reconciliation.action": "finish",
    "settle_bank_reconciliation.expected_revision": 1,
    "change_accounting_account.action": "change",
    "change_accounting_account.chart_role": "bank",
    "change_accounting_account.name": "Main bank account",
    "change_accounting_account.number": "1000",
    "change_accounting_period.action": "reopen_to_open",
    "change_accounting_period.expected_revision": 1,
    "check_accounting_books.expected_sequence": 1,
    "confirm_accounting_book_check.expected_sequence": 1,
    "confirm_accounting_book_check.looked_at_months": true,
    "confirm_accounting_book_check.settled": false,
    "hard_close_accounting_period.expected_revision": 1,
    "post_accounting_entry.preview_sha256": "a".repeat(64),
    "post_fund_transfer.preview_sha256": "a".repeat(64),
    "post_restriction_release.preview_sha256": "a".repeat(64),
    "read_accounting_restrictions.set_aside_skip": 0,
    "read_accounting_restrictions.skip": 0,
    "read_restriction_evidence.after_ordinal": 1,
    "review_restriction_evidence.evidence_ordinal": 1,
    "review_restriction_evidence.finding": "not_released",
    "review_restriction_evidence.restriction_key": "no_words_saved",
    "read_accounting_report_lines.after_ordinal": 1,
    "read_accounting_report_lines.chart_roles": null,
    "read_accounting_report_lines.donor_restriction": null,
    "read_accounting_report_lines.expense_function": null,
    "read_accounting_report_lines.first_day": null,
    "read_accounting_report_lines.last_day": null,
    "read_accounting_report_lines.mark_entries": 1,
    "checkout_giving_config.surface": "website",
    "complete_eve_replay_artifact.content_type": "application/json",
    "complete_eve_replay_artifact.sha256": "a".repeat(64),
    "begin_accounting_connection.provider": "quickbooks_online",
    "consume_accounting_connection.provider": "quickbooks_online",
    "begin_accounting_connection.scopes": ["com.intuit.quickbooks.accounting"],
    "begin_accounting_connection.state_sha256": "a".repeat(64),
    "begin_accounting_connection.replaces_sequence": 1,
    "reject_accounting_connection.reason": "declined",
    "cancel_recurring_staff.key": "sweep-cancel-key-0001",
    "close_monthly_follow_up.outcome": "dismissed",
    "correct_posted_gift.action": "fund_correction",
    "correct_posted_gift.revision": 0,
    "claim_eve_session_ownership_for_session.initiator_type":
      "authenticated_admin",
    "read_accounting_entries.origin": null,
    "read_accounting_cost_review.treatment": null,
    "read_accounting_payout_review.treatment": null,
    "read_accounting_refund_review.period_start": null,
    "read_accounting_release_review.period_start": null,
    "read_accounting_releases.before_sequence": null,
    "create_crm_note.linked_record_type": "donor_profile",
    "set_crm_party_kind.kind": "person",
    "create_eve_admin_memory_entry.scope_type": "admin_private",
    "create_field_support_assignment.currency": "usd",
    "create_field_support_assignment.currency_version": 0,
    "read_field_support_sources.after_kind": "fund",
    "read_field_support_sources.list": "assignment",
    "read_field_support_sources.search": null,
    "create_giving_source_code.code": "sweep-code",
    "create_ministry_update.visibility": "public",
    "create_organization_fund.name": "Sweep fund",
    "create_organization_fund.public_visibility": "listed",
    "create_organization_fund.restriction_class": "unrestricted",
    "create_worker.alias_is_pseudonym": false,
    "create_worker.public_alias": null,
    "decide_accounting_donor_terms.donor_restriction":
      "with_donor_restrictions",
    "decide_accounting_donor_terms.ends_by": "purpose",
    "decide_accounting_donor_terms.ends_on": null,
    "decide_accounting_donor_terms.held_as": "own",
    "decide_accounting_donor_terms.support_condition": "unconditional",
    "decide_accounting_donor_terms.terms_key": "no_words_saved",
    "crm_search_ids.term": "Donor",
    "search_crm_records.term": "Donor",
    "decide_accounting_placed_gifts.donor_restriction":
      "with_donor_restrictions",
    "decide_accounting_placed_gifts.ends_by": "purpose",
    "decide_accounting_placed_gifts.ends_on": null,
    "decide_accounting_placed_gifts.held_as": "own",
    "decide_accounting_placed_gifts.support_condition": "unconditional",
    "crm_donor_giving_keys.after_value": "9000000000000000",
    "crm_donor_giving_keys.sort": "total_given",
    "crm_donors_by_giving.after_value": "9000000000000000",
    "crm_donors_by_giving.sort": "total_given",
    "crm_party_facets.kind": null,
    "crm_party_facets.org_type": null,
    "crm_party_rows.join_touch": true,
    "crm_task_rows.term": null,
    "crm_duplicate_pairs.after_created_at": "2030-01-01T00:00:00Z",
    "crm_duplicate_pairs.after_rank": 1,
    "crm_duplicate_pairs.confidence": ["high", "possible", "low"],
    "crm_duplicate_pairs.kinds": ["person", "org", "unknown"],
    "crm_relationship_list.state": "all",
    "decide_follower_request.operation": "update",
    "decide_follower_request.status": "approved",
    "invite_worker.display_name": null,
    "invite_worker.legal_entity_id": null,
    "invite_worker.legal_name": null,
    "invite_worker.precise_location": null,
    "invite_worker.real_country": null,
    "log_care_activity.type": "check_in",
    "missionary_giving_summary.since": "2000-01-01",
    "missionary_posted_lines_page.after_date": "2100-01-01",
    "missionary_posted_lines_page.after_line": 1,
    "missionary_supporter_summary.since": "2000-01-01",
    "missionary_task_counts.day_end": "2100-01-01",
    "missionary_task_counts.day_start": "2000-01-01",
    "missionary_task_command.operation": "update",
    "missionary_task_sort_key.status": "not_started",
    "open_data_import_plan.content": JSON.stringify({
      schemaVersion: 2,
      target: { id: "staff-import", version: "1" },
      rowCount: 1,
    }),
    "end_data_import.wish": "cancel",
    "parked_allocation_destinations.kind": "event_case",
    "parked_provider_work.before": "2100-01-01",
    "pause_recurring_gift.resumes_on": null,
    "place_import_legal_hold.reason": "audit",
    "place_import_legal_hold.review_on": "2100-01-01",
    "place_import_legal_hold.scope": "import",
    "preview_posted_gift_change.action": "fund_correction",
    "preview_posted_gift_change.revision": 0,
    "preview_posted_gift_split.action": "amount_correction",
    "preview_posted_gift_split.revision": 0,
    "preview_recurring_pause.action": "pause",
    "preview_recurring_pause.resumes_on": null,
    "publish_workspace_resource.expected_revision": 4,
    "read_contribution_change_approvals.by_donation": false,
    "read_offered_resources.after_title": "a",
    "read_offered_resources.category": null,
    "read_offered_resources.search": null,
    "read_workspace_resources.after_title": "a",
    "read_workspace_resources.search": null,
    "react_to_ministry_update.kind": "like",
    "record_board_designation.amount_cents": 200_000,
    "record_board_designation.decided_by": "The board",
    "record_board_designation.decided_on": "2026-02-15",
    "record_board_designation.name": "Building reserve",
    "change_remembered_mapping.expected_sequence": 1,
    "change_remembered_mapping.expected_version": 1,
    "change_remembered_mapping.activity": "renamed",
    "read_remembered_mappings.search": "",
    "read_data_imports.from": null,
    "read_data_imports.kind": null,
    "read_data_imports.needs_attention": false,
    "read_data_imports.status": null,
    "read_data_imports.to": null,
    "record_data_import_value.option_id": "freq_m",
    "record_data_import_value.expected_revision": 1,
    "record_data_import_value.column": 2,
    "record_data_import_value.row": 2,
    "record_data_import_columns.separator": ",",
    "record_data_import_columns.text_encoding": "windows-1252",
    "record_data_import_file.file_type": "csv",
    "record_data_import_upload_part.from_byte": 0,
    "record_data_import_upload_part.received_bytes": 0,
    "request_data_import_file_read.read_revision": 1,
    "request_data_import_file_read.separator": ",",
    "register_imports_source_namespace.installation": "sweep",
    "register_imports_source_namespace.mode": "live",
    "register_imports_source_namespace.source_system": "sweep_system",
    "release_import_legal_hold.reason": "matter_ended",
    "request_reply_mailbox_check.address": "sweep-box@outside.example.test",
    "request_reply_mailbox_check.label": "Office mailbox",
    "request_contribution_change.action": "fund_correction",
    "request_reviewed_gift_change.action": "fund_correction",
    "request_reviewed_gift_change.revision": 0,
    "resolve_parked_provider_work.kind": "event_case",
    "resolve_parked_provider_work.action": "adopt",
    "restrict_worker_publication.alias_is_pseudonym": false,
    "confirm_import_addresses.action": "confirm",
    "reverse_import.action": "reverse",
    "review_profile_revision.decision": "approve",
    "save_contribution_approval_policy.mode": "separation_of_duties",
    "save_expense_program.expected_currency": "usd",
    "save_expense_program.expected_time_zone": "UTC",
    "close_expense_draft.expected_version": 1,
    "read_reimbursements.section": null,
    "record_reimbursement_payment.happened_on": "2026-03-15",
    "record_reimbursement_payment.kind": "return",
    "record_reimbursement_payment.overpaid_minor": null,
    "record_reimbursement_payment.reference": "Check 1042",
    "release_reimbursement_package.handed_on": "2026-01-15",
    "release_reimbursement_package.handed_to": "Payroll office",
    "release_reimbursement_package.method": "sent_file",
    "decide_expense_claim.disposition": "rejected",
    "decide_expense_claim.note": "Not an expense of the organization",
    "record_expense_card_payment.amount_minor": 1,
    "record_expense_card_payment.currency": "usd",
    "record_expense_card_payment.version": 1,
    "save_expense_claim.amount_minor": 13_742,
    "save_expense_claim.currency": "usd",
    "save_expense_claim.expected_version": 1,
    "save_expense_claim.incurred_on": "2026-01-15",
    "save_expense_claim.paid_by_claimant": true,
    "submit_expense_claim.expected_version": 1,
    "save_expense_program.expected_version": 1,
    "save_expense_program.state": "on",
    "choose_field_account_cadence.cadence": "biweekly",
    "choose_field_account_cadence.expected_version": 1,
    "close_field_account_cycle.currency": "usd",
    "close_field_account_cycle.number": 1,
    "read_field_account_close.currency": "usd",
    "read_field_account_close.number": 1,
    "read_field_account_opening_corrections.currency": "usd",
    "correct_field_account_opening.currency": "usd",
    "read_field_account_cycles.before": null,
    "read_field_account_integrity.list": "open",
    "repair_field_account_integrity_case.expected_version": 2,
    "review_field_account_opening.currency": "usd",
    "review_field_account_opening.through_date": "2025-12-31",
    "place_field_records_hold.basis": "litigation",
    "place_field_records_hold.family": "support",
    "read_field_record_list.cause": null,
    "read_field_record_list.purpose": "support_participant",
    "record_field_record_results.purpose": "support_participant",
    "release_field_records_hold.reason": "matter_ended",
    "save_field_records_period.expected_version": 1,
    "save_field_records_period.keep_length": 7,
    "save_field_records_period.schedule": "support_participant.US",
    "save_field_records_period.schedule_version": 1,
    "continue_field_account_opening_shadow.currency": "usd",
    "read_field_account_readiness.currency": "usd",
    "prepare_field_account_readiness.currency": "usd",
    "prepare_field_account_readiness.expected_version": 0,
    "read_field_account_opening_shadow.currency": "usd",
    "start_field_account_opening_shadow.currency": "usd",
    "start_field_account_opening_shadow.expected_version": 1,
    "read_field_account_start.currency": "usd",
    "start_field_accounts.currency": "usd",
    "save_field_account_opening.currency": "usd",
    "save_field_account_opening.expected_version": 1,
    "save_field_account_opening.reviewed_sha256": null,
    "save_field_account_opening.state": "withdrawn",
    "save_field_account_opening.stated": null,
    "save_field_account_opening.through_date": null,
    "read_field_account_cycles.currency": "usd",
    "save_field_account_publication.expected_version": 0,
    "save_field_account_publication.profile": "activity_only",
    "save_field_support_updates.expected_version": 1,
    "save_ministry_update.visibility": "public",
    "save_workspace_resource_draft.expected_revision": 4,
    "save_mission_control_automation_rule.enabled": false,
    "save_mission_control_automation_rule.mode": "simple",
    "save_mission_control_automation_rule.run_mode": "review_first",
    "save_mission_control_automation_rule.activation_status": "draft",
    "search_support_tickets.queue_id": null,
    "search_support_tickets.status": null,
    "search_support_tickets.term": "subject",
    "create_eve_admin_memory_entry.source": "manual",
    "review_sealed_care_emergency.saw_take_over": false,
    "save_ministry_update.expected_draft": false,
    "submit_ministry_update.expected_draft": false,
    "sealed_care_case.before_no": 2,
    "sealed_care_case_files.before": "2100-01-01",
    "sealed_care_case_log.before": "2100-01-01",
    "sealed_care_intake.before_no": 2,
    "sealed_care_intakes.before": "2100-01-01",
    "sealed_care_intakes.closed": false,
    "set_assignment_legal_entity.scope": "legal_entity",
    "set_card_fee_setting.choice": "off",
    "set_card_fee_setting.rate_bps": 220,
    "set_contribution_approval_policy.mode": "separation_of_duties",
    "set_data_import_column_clear.action": "take_back",
    "set_data_import_column_clear.column": 1,
    "set_data_import_column_clear.values": null,
    "set_data_import_column_mode.column": 1,
    "set_data_import_column_mode.mode": "ignore",
    "set_deductibility_default.policy": "fully_deductible",
    "set_eve_retention_hold.scope_type": "artifact",
    "set_legal_entity_tax_time_zone.time_zone": "America/Chicago",
    "set_missionary_gift_statement.expected_version": 1,
    "set_missionary_gift_statement.statement": "Sweep statement",
    "set_organization_fund_code.fund_code": "sweep-code",
    "set_organization_fund_visibility.public_visibility": "listed",
    "set_sealed_care_participant.care_role": "carer",
    "set_site_identity.name": "Sweep site",
    "set_worker_identity.security_level": null,
    "set_worker_identity.public_alias": null,
    "staff_contribution_list.after_value": "2100-01-01",
    "staff_contribution_list.search_pattern": "%sweep%",
    "staff_donor_intake_gifts.limit": 25,
    "staff_gift_command_history.actions": ["staged_gift_posted"],
    "staff_gift_list.after_value": "2100-01-01",
    "staff_gift_list.search_pattern": "%sweep%",
    "staff_giving_report_snapshot.slice": "funds",
    "staff_posted_lines_page.after_date": "2100-01-01",
    "staff_posted_lines_page.after_line": 1,
    "staff_update_readers.after_name": "a",
    "staff_update_readers.search": null,
    "staff_worker_legacy_gifts.after_created_at": "2000-01-01",
    "staff_worker_legacy_gifts.since": "2000-01-01",
    "start_data_import.kind": "people_import",
    "start_data_import_upload.file_type": "csv",
    "start_data_import_upload.profile_id": "staff-import",
    "start_data_import_upload.profile_version": "2",
    "assign_support_conversation.reason": "manual",
    "record_support_request.channel": "phone",
    "record_support_request.received_at": null,
    "save_support_address_setup.address_policy": null,
    "save_support_address_setup.mail_service": "google",
    "save_support_address_setup.path": null,
    "save_support_address_setup.public_address": null,
    "submit_ministry_update.visibility": "public",
    "support_create_ticket.public_id": "SWEEP-1",
    "support_create_ticket.queue_id": "donor_care",
    "support_send_reply.mode": "draft",
    "unassigned_support_conversations.after_updated_at": "2100-01-01",
    "unassigned_support_conversations.label_slugs": null,
    "unassigned_support_conversations.status": null,
    "unassigned_support_conversations.term": null,
    "upsert_admin_location.status": "published",
    "upsert_admin_location.type": "missionary",
    "write_missionary_task.operation": "update",
  }),
);

export type Call = { arguments: string; values: unknown[]; passed: string[] };

function plainValue(routine: Routine, parameter: Parameter) {
  const name = bare(parameter);

  const specific = `${routine.name}.${name}`;

  const atTheCall = VALUES_AT_THE_CALL.get(specific);

  if (atTheCall !== undefined) {
    return atTheCall();
  }

  const known = VALUES.has(specific) ? VALUES.get(specific) : VALUES.get(name);

  if (known !== undefined) {
    return known;
  }

  if (parameter.type.endsWith("[]")) {
    return "{}";
  }

  if (parameter.type === "uuid") {
    return randomUUID();
  }

  if (parameter.type === "text") {
    return `Sweep ${name.replaceAll("_", " ")}`;
  }

  if (parameter.type.startsWith("timestamp") || parameter.type === "date") {
    return new Date();
  }

  if (parameter.type === "bytea") {
    return Buffer.alloc(32, 1);
  }

  return parameter.type === "boolean" ? true : 1;
}

export function buildCall(
  routine: Routine,
  own: Organization,
  organizationOf: (parameter: Parameter) => Organization,
): Call {
  const chosen = routine.parameters.flatMap((parameter) => {
    const organization = organizationOf(parameter);
    const target = namedRow(routine, parameter);

    if (isTenant(parameter)) {
      return [{ parameter, value: organization.side.tenant, named: true }];
    }

    const json = jsonArgument(routine, parameter);

    if (json !== undefined) {
      const named = "names" in json;

      return [
        {
          parameter,
          value:
            !named && json.value === null
              ? null
              : JSON.stringify(named ? json.names(organization) : json.value),
          named,
        },
      ];
    }

    if (target?.isNew && organization === own) {
      return [{ parameter, value: randomUUID(), named: false }];
    }

    if (target !== null) {
      const id = seededRow(organization, target.table)[target.column];

      return [
        {
          parameter,
          value: parameter.type.endsWith("[]") ? [id] : id,
          named: true,
        },
      ];
    }

    const specific = `${routine.name}.${bare(parameter)}`;

    return parameter.optional &&
      !VALUES.has(specific) &&
      !VALUES_AT_THE_CALL.has(specific)
      ? []
      : [{ parameter, value: plainValue(routine, parameter), named: false }];
  });

  return {
    arguments: chosen
      .map(
        ({ parameter }, index) =>
          `${parameter.name} => $${index + 1}::${parameter.type}`,
      )
      .join(", "),
    values: chosen.map(({ value }) => value),
    passed: chosen
      .filter(({ named }) => named)
      .flatMap(({ parameter, value }) =>
        isJson(parameter)
          ? (String(value).match(UNIQUE_VALUES) ?? [])
          : [value].flat().map(String),
      ),
  };
}

export const idParameters = (routine: Routine) =>
  routine.parameters.filter((parameter) => {
    const json = jsonArgument(routine, parameter);

    return (
      (json !== undefined && "names" in json) ||
      (/^(uuid|text)/.test(parameter.type) &&
        namedRow(routine, parameter) !== null)
    );
  });

export const newRowParameters = (routine: Routine) =>
  idParameters(routine).filter(
    (parameter) => namedRow(routine, parameter)?.isNew,
  );

export function sameRowParameters(routine: Routine) {
  const rows = new Map<string, Parameter[]>();

  for (const parameter of idParameters(routine)) {
    const { table } = namedRow(routine, parameter) ?? {};

    if (table !== undefined) {
      rows.set(table, [...(rows.get(table) ?? []), parameter]);
    }
  }

  return [...rows.values()].filter((parameters) => parameters.length > 1);
}

export const tenantParameters = (routine: Routine) =>
  routine.parameters.filter(isTenant);

export const unknownJsonParameters = (routine: Routine) =>
  jsonParameters(routine).filter(
    (parameter) => jsonArgument(routine, parameter) === undefined,
  );

export function emptyRows(routine: Routine, organization: Organization) {
  return routine.parameters.flatMap((parameter) => {
    const target = namedRow(routine, parameter);

    return target !== null &&
      (organization.rows.get(target.table)?.[target.column] ?? null) === null
      ? [`${target.table}.${target.column}`]
      : [];
  });
}

export function unusedEntries(routines: Routine[]) {
  const names = new Set(
    routines.flatMap((routine) =>
      routine.parameters.flatMap((parameter) => [
        bare(parameter),
        `${routine.name}.${bare(parameter)}`,
        `${routine.name}.${unprefixed(parameter)}`,
        jsonArgumentKey(routine, parameter),
      ]),
    ),
  );

  return [
    ...NAMED_ROW.keys(),
    ...NEW_ROW_ID.keys(),
    ...VALUES.keys(),
    ...VALUES_AT_THE_CALL.keys(),
    ...JSON_ARGUMENTS.keys(),
    ...CALLER_KEYS,
    ...NOT_A_ROW_ID,
  ].filter((name) => !names.has(name));
}
