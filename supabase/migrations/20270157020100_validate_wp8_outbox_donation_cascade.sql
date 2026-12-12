-- AL-2681. Only after 20270157020000 commits, validate the tenant key.
-- SHARE UPDATE EXCLUSIVE on donation_saga_outbox and ROW SHARE on
-- donations allow ordinary reads and writes throughout this single scan.
-- A failure loses scan progress. The committed swap still checks new rows.
-- Resolve contention or investigate drift without discarding history.
--
-- Recovery for 20270157020100. Read both versions and both catalog checks.
-- Expect swapped=true before validation and validated=true after commit.
-- If only the swap committed, resume here. A repeat validation is a no-op.
-- Never repeat the swap to recover validation. Repair only a confirmed
-- missing ledger entry per docs/ops/release-job.md. Stop on drift or doubt.
-- Down: keep both files on application rollback. Correct forward.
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
--   AND c.convalidated
--   AND pg_catalog.pg_get_constraintdef(c.oid) = pg_catalog.format(
--     'FOREIGN KEY (%s) REFERENCES %s(%s)%s',
--     e.child_cols, c.confrelid::regclass, e.parent_cols, e.action)) AS validated
-- FROM pg_catalog.pg_constraint AS c
-- LEFT JOIN expected AS e ON e.name = c.conname::text
-- WHERE c.conrelid = 'public.donation_saga_outbox'::regclass
--   AND c.confrelid = 'public.donations'::regclass AND c.contype = 'f';
-- Check ends

BEGIN;
SET LOCAL lock_timeout = '500ms';
SET LOCAL statement_timeout = '5min';

ALTER TABLE public.donation_saga_outbox
  VALIDATE CONSTRAINT donation_saga_outbox_donation_same_tenant_fk;

COMMIT;
