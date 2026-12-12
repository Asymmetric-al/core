-- AL-2681 WP8a/WP8b. Deleting an otherwise deletable legacy gift also
-- removes its outbox history (20261201030000, item 5). A NO ACTION check
-- can run before the original donation_id cascade and reject that delete.
-- Every composite match names the same id, so none can reach another row.
-- Keep the original key and MATCH SIMPLE. Legacy account fields and a
-- refund's generated checkout_amount can be null (20270120010000).
-- The donor RESTRICT key, legacy freeze and provider seals still apply.
--
-- One short ALTER takes ACCESS EXCLUSIVE on the outbox and locks donations
-- to replace the FK triggers. Bound each lock wait below the usual deadlock
-- timeout and the entire ALTER to 5s. No scan under these locks. The old
-- keys checked existing rows and the replacements enforce new writes at
-- once. Validate separately in 20270157020100 after releasing the locks.
--
-- Check begins
-- SELECT count(*) = 3 AND bool_and(confdeltype = 'c') AS swapped
-- FROM pg_catalog.pg_constraint
-- WHERE conrelid = 'public.donation_saga_outbox'::regclass
--   AND confrelid = 'public.donations'::regclass AND contype = 'f'
--   AND conname IN ('donation_saga_outbox_donation_same_tenant_fk',
--                   'donation_saga_outbox_account_fk',
--                   'donation_saga_outbox_intake_amount_fk');
-- Check ends
-- If committed but unrecorded, repair this ledger entry per
-- docs/ops/release-job.md before resuming. A repeat would replace the keys
-- again and clear validation. On lock timeout the whole swap rolls back.
-- Down: keep both files applied on application rollback. Reverting the
-- actions would reintroduce the ordering bug. Correct drift forward.

BEGIN;
SET LOCAL lock_timeout = '500ms';
SET LOCAL statement_timeout = '5s';

ALTER TABLE public.donation_saga_outbox
  DROP CONSTRAINT donation_saga_outbox_donation_same_tenant_fk,
  DROP CONSTRAINT donation_saga_outbox_account_fk,
  DROP CONSTRAINT donation_saga_outbox_intake_amount_fk,
  ADD CONSTRAINT donation_saga_outbox_donation_same_tenant_fk
    FOREIGN KEY (tenant_id, donation_id)
    REFERENCES public.donations (tenant_id, id)
    ON DELETE CASCADE NOT VALID,
  ADD CONSTRAINT donation_saga_outbox_account_fk
    FOREIGN KEY (tenant_id, donation_id, provider_account_ref, livemode)
    REFERENCES public.donations (tenant_id, id, provider_account_ref, livemode)
    ON DELETE CASCADE NOT VALID,
  ADD CONSTRAINT donation_saga_outbox_intake_amount_fk
    FOREIGN KEY (tenant_id, donation_id, provider_account_ref, livemode, checkout_amount, currency)
    REFERENCES public.donations (tenant_id, id, provider_account_ref, livemode, amount, currency)
    ON DELETE CASCADE NOT VALID;

COMMIT;
