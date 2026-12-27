# Commands that write an organization's records

Measured on 27 December 2026 on the schema of `develop`, from the functions that the
server key or a signed-in person may run. 479 of them write to a table that holds an
organization's records, themselves or through a function they call. A command that
exists in two schemas is counted once, and as unchecked if one of the two checks
nothing.

| Check of the organization                                                                                                                              | Commands |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| At the common entry: `tenant_guard.begin_human_command`, `tenant_guard.begin_donor_stop_command`, `private.share_lock_tenant` or `private.lock_tenant` | 277      |
| In their own way: they read `public.tenants`, themselves or through a function such as `authz.caller_tenant_ids`                                       | 31       |
| None                                                                                                                                                   | 171      |

This was read from the text of the functions. It finds a write or a check that is
spelled out, and not one that is put together at run time. Before step 2 is built, a
test has to read it from the database again, so that a new command without a check
fails.

Beside the commands, the server key may insert into 103 of the 336 tables, update 96
and delete from 77. A signed-in person may insert into 14, update 13 and delete from
12, all under row policies that ask for an active organization.

## Commands without a check

### Eve (51)

During a recovery (step 2): skip the organization.

`activate_eve_model_policy`, `append_eve_shared_context_claim`, `apply_eve_model_budget_override`, `attest_eve_launch_runtime`, `claim_due_eve_engineering_monitors`, `claim_eve_engineering_monitor_for_worker`, `claim_eve_notification_record`, `claim_eve_replay_artifact_expiry`, `complete_eve_notification_attempt`, `consult_eve_approval_budget_policy`, `consult_eve_runtime_budget_policy`, `create_eve_admin_memory`, `create_eve_model_budget_override`, `create_eve_model_policy_draft`, `decide_eve_policy_approval`, `defer_eve_notification_attempt`, `delete_eve_admin_memory`, `enqueue_eve_notification_record`, `ensure_eve_notification_channels`, `evaluate_eve_model_policy_draft`, `eve_retention_claim_artifact`, `eve_retention_expire_audit_event`, `eve_retention_expire_manifest`, `eve_retention_expire_notification`, `eve_retention_expire_run_summary`, `eve_retention_expire_unowned`, `eve_retention_finalize_artifact`, `eve_retention_release_artifact`, `expire_eve_audit_event`, `expire_eve_launch_canaries`, `expire_eve_launch_canary`, `expire_eve_launch_manifest`, `expire_eve_notification_record`, `expire_eve_run_summary`, `expire_eve_unowned_retention_records`, `finalize_eve_replay_artifact_expiry`, `finish_eve_engineering_monitor_run_for_worker`, `record_eve_engineering_finding_outcome_for_worker`, `record_eve_governance_decision_for_worker`, `release_eve_engineering_monitor_lease`, `release_eve_engineering_monitor_lease_for_worker`, `release_eve_replay_artifact_deletion`, `request_eve_policy_approval`, `resolve_eve_shared_context_conflict`, `rollback_eve_model_policy`, `set_eve_admin_memory_auto_save`, `set_eve_kill_switch`, `set_eve_release_safety_control`, `start_eve_engineering_monitor_run_for_worker`, `update_eve_admin_memory`, `upsert_eve_engineering_finding`

### Outgoing and incoming mail (21)

During a recovery (step 2): store what arrives. Claim and send nothing.

`inbound_email_ensure_routing_review`, `inbound_email_link_support_message`, `inbound_email_record_attachments`, `inbound_email_record_body`, `inbound_email_release_dispatch`, `mail_delivery_apply_event`, `mail_delivery_claim`, `mail_delivery_claim_anchored`, `mail_delivery_defer_target_anchored`, `mail_delivery_open`, `mail_delivery_open_anchored`, `mail_delivery_receipt_request_anchored`, `mail_delivery_repair`, `mail_delivery_repair_anchored`, `mail_delivery_settle`, `mail_delivery_settle_anchored`, `mail_delivery_sweep`, `mail_inbound_store`, `mail_prepare_test_request`, `mark_tenant_email_settings_inbound_proven`, `record_mail_suppression_audit`

### Files and media (18)

During a recovery (step 2): skip the organization.

`atomic_update_profile_with_audit`, `claim_file_removal`, `claim_media_generation_purges`, `claim_media_staging_sweeps`, `complete_media_purge_claim`, `declare_media_finalize`, `delete_import_sweep_artifact`, `discard_backfilled_donor_avatar`, `discard_file`, `fail_abandoned_media_uploads`, `finish_file_removal`, `gift_receipt_file_fail`, `gift_receipt_file_finish`, `plan_import_storage_holds`, `prepare_media_upload_token`, `publish_media_finalize`, `record_checked_file`, `record_import_storage_hold`

### Imports (5)

During a recovery (step 2): skip the organization.

`claim_import_purge`, `finish_import_sweep`, `halt_imports_kind`, `purge_import_chunk`, `report_import_sweep_page`

### Money from the provider, refunds and disputes (30)

During a recovery (step 2): store what the provider sends. Apply it after the recovery.

`abandon_unpaid_intake`, `advance_contribution_refund_attempt`, `apply_account_event`, `apply_contribution_adjustment_locked`, `apply_invoice`, `apply_payment_outcome`, `apply_subscription_state`, `check_posted_gifts_contract`, `claim_contribution_refund_attempt_locked`, `claim_correction_receipt_snapshot`, `claim_deferred_dispute`, `claim_deferred_refund`, `claim_provider_event`, `compare_provider_payments`, `compare_provider_reversals`, `confirm_payment_account_onboarding`, `converge_contribution_refund_attempt_locked`, `defer_payment_event`, `ended_payment_comparison`, `ensure_contribution_approval_sla_notifications`, `finalize_contribution_refund_attempt_locked`, `note_contribution_refund_recovery`, `purge_intake_attempts`, `reconcile_payment_account`, `record_provider_event_failure`, `record_recurring_op_result`, `record_settlement_failure`, `release_contribution_refund_claim_locked`, `replace_staged_gift_allocations`, `take_intake_attempt`

### Ministry updates (12)

During a recovery (step 2): refuse.

`atomic_add_post_comment`, `atomic_create_post_with_audit`, `atomic_delete_post_with_audit`, `atomic_fire_post`, `atomic_like_post`, `atomic_pray_for_post`, `atomic_unfire_post`, `atomic_unlike_post`, `atomic_unpray_for_post`, `atomic_update_post_with_audit`, `decrement_post_comment_count`, `missionary_workspace_post_delete`

### Links and invitations (11)

During a recovery (step 2): refuse.

`confirm_protected_landing`, `consume_protected_landing`, `end_unsent_protected_link`, `finish_address_change`, `issue_invitation_link`, `issue_membership_protected_link`, `issue_protected_link`, `issue_site_protected_link`, `redeem_protected_link`, `seal_protected_landing`, `stash_protected_landing_session`

### Work that waits (claims, dispatches) (10)

During a recovery (step 2): skip the organization.

`acquire_workflow_work_claim`, `claim_workflow_chunk`, `claim_workflow_dispatch_request`, `complete_workflow_chunk`, `complete_workflow_dispatch_request`, `pause_workflow_chunk`, `record_workflow_dispatch_failure`, `record_workflow_dispatch_outcome`, `release_workflow_work_claim`, `renew_workflow_chunk`

### Missionary workspace (11)

During a recovery (step 2): refuse.

`atomic_update_missionary_with_audit`, `donor_party_for_insert`, `missionary_activity_create`, `missionary_follower_request_write`, `missionary_own_record_write`, `missionary_task_write`, `missionary_workspace_activity_create`, `missionary_workspace_donor_write`, `missionary_workspace_follower_request_write`, `missionary_workspace_record_write`, `missionary_workspace_task_write`

### Other (2)

During a recovery (step 2): refuse.

`atomic_delete_comment_thread`, `seed_support_hub_defaults`

## Commands with a check of their own (31)

`activate_eve_launch_manifest`, `attach_backfilled_donor_avatar`, `claim_verified_domain`, `close_eve_launch_canary`, `create_crm_table_named_view`, `delete_crm_table_named_view`, `grant_eve_launch_permission`, `issue_address_change`, `issue_admin_invitation`, `issue_operator_handoff`, `press_protected_link`, `provision_tenant`, `react_to_ministry_update`, `record_address_change`, `record_domain_attachment`, `record_domain_check`, `record_settlement_page`, `record_staff_proof`, `record_website_recheck`, `request_import_sweeps`, `review_eve_launch_manifest`, `save_crm_tenant_table_default`, `save_crm_user_table_preference`, `set_eve_release_control`, `set_tenant_status`, `start_backfill_donor_avatar`, `start_donor_avatar_upload`, `start_first_domain_verification`, `start_settlement_read`, `touch_operator_domain_verification_check`, `update_crm_table_named_view`
