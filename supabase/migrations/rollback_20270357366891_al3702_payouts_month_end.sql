-- Rollback for AL-3702: what of the payment processor keeps a month from closing for good.
--
-- The function only reads, so nothing is lost. Roll back the hard close first: it asks this
-- function for every month.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF pg_catalog.to_regclass('private.accounting_payout_balances') IS NOT NULL THEN
    RAISE EXCEPTION 'al3702: roll back 20270357366892 first' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION private.close_payouts(UUID, UUID, BIGINT, DATE);

COMMIT;
