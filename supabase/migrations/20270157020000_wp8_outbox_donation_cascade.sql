-- LOCK-REVIEWED: issue=AL-2681 Prelock donations then donation_saga_outbox NOWAIT in a quiet window to avoid a writer cycle during the tenant FK swap. No scan before commit.
-- AL-2681 WP8a/WP8b. A tenant NO ACTION check can preempt the original
-- donation_id cascade on an otherwise deletable legacy gift (20261201030000).
-- Match that cascade only on the tenant key. Null legacy account fields
-- skip the wider MATCH SIMPLE keys. Leave those keys validated, the donor
-- and receipt restrictions intact, and the legacy and provider seals in force.
--
-- Drain readers and workers on BOTH tables for a quiet swap. Take ACCESS
-- EXCLUSIVE on donations first (intake order), then donation_saga_outbox.
-- NOWAIT on both avoids queuing behind a transaction needing the other
-- table. On 55P03 stop. The swap rolls back. No retry loop or longer waits.
-- The old key already checked the same columns. Enforce new writes at once
-- without scanning under these locks. Commit before 20270157020100.
--
-- Recovery for 20270157020000. Read both versions and both catalog checks.
-- Old keys give false/false, swapped true/false, validated true/true.
-- Repeating the swap clears validation. For a confirmed missing record
-- after commit, repair only that version per docs/ops/release-job.md.
-- Stop on drift or uncertainty. Resume at the first unapplied file only
-- after resolving contention. Keep both files on application rollback.
-- Down: correct forward. Reversing the action restores the ordering bug.
-- Ledger begins
-- SELECT version FROM supabase_migrations.schema_migrations
-- WHERE version IN ('20270157020000', '20270157020100') ORDER BY version;
-- Ledger ends
-- Check begins
-- WITH expected(name, child_cols, parent_cols, action) AS (VALUES
--   ('donation_saga_outbox_donation_id_fkey', 'donation_id', 'id', ' ON DELETE CASCADE'),
--   ('donation_saga_outbox_donation_same_tenant_fk', 'tenant_id, donation_id', 'tenant_id, id', ' ON DELETE CASCADE'),
--   ('donation_saga_outbox_account_fk', 'tenant_id, donation_id, provider_account_ref, livemode',
--    'tenant_id, id, provider_account_ref, livemode', ''),
--   ('donation_saga_outbox_intake_amount_fk', 'tenant_id, donation_id, provider_account_ref, livemode, checkout_amount, currency',
--    'tenant_id, id, provider_account_ref, livemode, amount, currency', '')
-- )
-- SELECT count(*) = 4 AND bool_and(e.name IS NOT NULL
--   AND (c.convalidated OR e.name = 'donation_saga_outbox_donation_same_tenant_fk')
--   AND pg_catalog.pg_get_constraintdef(c.oid) = pg_catalog.format(
--     'FOREIGN KEY (%s) REFERENCES %s(%s)%s%s',
--     e.child_cols, c.confrelid::regclass, e.parent_cols, e.action,
--     CASE WHEN c.convalidated THEN '' ELSE ' NOT VALID' END)) AS swapped
-- FROM pg_catalog.pg_constraint AS c
-- LEFT JOIN expected AS e ON e.name = c.conname::text
-- WHERE c.conrelid = 'public.donation_saga_outbox'::regclass
--   AND c.confrelid = 'public.donations'::regclass AND c.contype = 'f';
-- Check ends

BEGIN;
SET LOCAL lock_timeout = '500ms';
SET LOCAL statement_timeout = '5s';

LOCK TABLE public.donations, public.donation_saga_outbox
  IN ACCESS EXCLUSIVE MODE NOWAIT;

ALTER TABLE public.donation_saga_outbox
  DROP CONSTRAINT donation_saga_outbox_donation_same_tenant_fk,
  ADD CONSTRAINT donation_saga_outbox_donation_same_tenant_fk
    FOREIGN KEY (tenant_id, donation_id)
    REFERENCES public.donations (tenant_id, id)
    ON DELETE CASCADE NOT VALID;

COMMIT;
