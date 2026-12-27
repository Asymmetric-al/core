-- Rollback of 20270321010000_al2671_field_policy_program_tables_and_columns.sql
-- (AL-2671 FR-61). Deletes the baseline rows that file added and nothing else;
-- no record type below had a row before it. The columns are then unclassified
-- again, which denies on every surface, as the closed rows did. Revert the
-- 22 record types and internal_unprojected_tables in
-- docs/security/field-policies/manifest.json with it, or the field-policy gate
-- reports ROW_MISSING.
BEGIN;
SET LOCAL lock_timeout = '5s';

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL
   AND record_type IN (
     'account_claim_requests',
     'contribution_adjustments',
     'donation_intake_contacts',
     'donation_intake_lines',
     'donation_intake_requests',
     'donor_activities',
     'donor_feed_preferences',
     'follower_requests',
     'follows',
     'gift_receipt_files',
     'missionary_tasks',
     'payment_event_cases',
     'payment_observations',
     'payment_repair_cases',
     'post_comments',
     'post_fires',
     'post_likes',
     'post_prayers',
     'posts',
     'staged_gift_allocations',
     'staged_gift_holds',
     'staged_gifts'
   );

COMMIT;
