-- AL-2678 (WP5 rest, "r5b"; brief stage5/wp5-rest.md section 3, invariant 13;
-- rulings WP5 part 2 Q8 and WP8a part 2 R2 Q15). Every donor row carries a
-- Party: public.donors.party_id becomes NOT NULL and the temporary fill
-- trigger of 20261125050100 and its function are dropped.
--
-- Expand-then-contract (plan 7.4; working rule 1): release 8 deployed every
-- shipped donor writer naming party_id. Four shipped writers obtain a Party
-- through public.donor_party_for_insert (public.begin_donation_saga,
-- public.atomic_create_donation_with_audit, tenant_guard.add_partner and
-- tenant_guard.money_apply_payment_event); the fifth,
-- private.insert_giver_donor, takes party_id as a required argument and
-- refuses any Party not in the entered organization (42501) before inserting.
-- No shipped TypeScript or SQL writer inserts into public.donors without a
-- Party. The count gate below enforces that 0 donors have NULL party_id at
-- the moment of the release before any DDL executes.
--
-- 1. Lock public.donors in ACCESS EXCLUSIVE mode up front (under
--    lock_timeout = '5s'). Both DROP TRIGGER and ALTER COLUMN SET NOT NULL
--    require ACCESS EXCLUSIVE on public.donors, so taking it first blocks
--    intervening writes between the count gate and SET NOT NULL and avoids a
--    SHARE ROW EXCLUSIVE -> ACCESS EXCLUSIVE lock-upgrade deadlock against
--    concurrent read-then-write gift transactions.
--    Because this migration runs in one transaction (and DROP TRIGGER itself
--    takes ACCESS EXCLUSIVE on public.donors), adding a NOT VALID CHECK and
--    validating it in the same transaction would still hold ACCESS EXCLUSIVE
--    across the scan; a multi-transaction CHECK split is unnecessary for a
--    15-row table (~2 ms total; ~6 ms at 15,000 rows, 1,000x larger).
-- 2. Count gate: if any donor has party_id IS NULL, raise 23502 naming only
--    the count (no donor IDs or PII) and abort so the trigger, function,
--    column nullability and every row remain unchanged.
-- 3. Drop trigger donors_fill_party_after_insert_temp on public.donors and
--    function public.donors_fill_party_after_insert_temp() (nothing else
--    references it).
-- 4. Set public.donors.party_id NOT NULL. Existing constraints
--    donors_party_same_tenant_fk and donors_party_requires_tenant remain, so
--    every donor carries both a non-NULL party_id and its matching tenant_id.
--
-- Locks at migration time, held from LOCK TABLE to COMMIT:
--   ACCESS EXCLUSIVE on public.donors, plus object locks on the dropped
--   trigger and function. A long reader on public.donors can delay acquisition
--   for up to this file's lock_timeout = '5s' (which bounds acquisition only,
--   not the hold). While the request is pending and while the lock is held to
--   COMMIT, every incoming reader and writer on public.donors (including a
--   later gift transaction) queues behind it and waits by its own
--   statement_timeout or non-zero lock_timeout, not by this file's 5s timeout.
--   Under the held lock, the NULL count gate and ALTER COLUMN party_id SET NOT
--   NULL validation make two separate passes over public.donors. On 55P03
--   (lock timeout) nothing is changed; dispatch the release again from branch
--   production in a quiet window.
--
-- Recovery. A second run after COMMIT stops at DROP TRIGGER (42704, trigger
-- does not exist) inside the transaction and changes nothing. This file has
-- committed when this read-only check returns true (false before it, never
-- an error):
-- Check begins
--   SELECT EXISTS (
--     SELECT 1 FROM pg_catalog.pg_attribute
--      WHERE attrelid = 'public.donors'::pg_catalog.regclass
--        AND attname = 'party_id'
--        AND attnotnull
--   )
--   AND NOT EXISTS (
--     SELECT 1 FROM pg_catalog.pg_trigger
--      WHERE tgrelid = 'public.donors'::pg_catalog.regclass
--        AND tgname = 'donors_fill_party_after_insert_temp'
--        AND NOT tgisinternal
--   )
--   AND pg_catalog.to_regprocedure('public.donors_fill_party_after_insert_temp()') IS NULL AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261129020100.
--
-- Down (one transaction): drops NOT NULL on public.donors.party_id and
-- restores public.donors_fill_party_after_insert_temp() (owner, comment,
-- revokes) and trigger donors_fill_party_after_insert_temp from
-- 20261125050100.
-- Down begins
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   LOCK TABLE public.donors IN ACCESS EXCLUSIVE MODE;
--   ALTER TABLE public.donors ALTER COLUMN party_id DROP NOT NULL;
--   \lines 312-379 of 20261125050100_parties_account_links_and_own_rows.sql
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.donors IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  v_missing BIGINT;
BEGIN
  SELECT pg_catalog.count(*)
    INTO v_missing
    FROM public.donors
   WHERE party_id IS NULL;
  IF v_missing > 0 THEN
    RAISE EXCEPTION 'r5b preflight failed: % donors have no Party; nothing was changed', v_missing
      USING ERRCODE = '23502';
  END IF;
END
$$;

DROP TRIGGER donors_fill_party_after_insert_temp ON public.donors;
DROP FUNCTION public.donors_fill_party_after_insert_temp();

ALTER TABLE public.donors
  ALTER COLUMN party_id SET NOT NULL;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
