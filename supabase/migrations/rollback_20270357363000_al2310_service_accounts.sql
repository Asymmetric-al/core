-- Rollback of 20270357363000_al2310_service_accounts.sql. Operator use only;
-- the migration runner never applies it. Run it only while that migration is
-- the newest applied. It refuses while an account, a grant or an audit record
-- of an agent exists, because dropping the columns would lose who acted.
--
-- The audit check reads the whole of public.audit_logs before that table is
-- locked. The lock that follows is held for one statement.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE authz.service_accounts IN ACCESS EXCLUSIVE MODE;
LOCK TABLE authz.service_account_capability_grants IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM authz.service_accounts)
     OR EXISTS (SELECT 1 FROM authz.service_account_capability_grants)
     OR EXISTS (
       SELECT 1
         FROM public.audit_logs
        WHERE acted_by_agent IS NOT NULL
           OR token_id IS NOT NULL
           OR human_owner_id IS NOT NULL
     ) THEN
    RAISE EXCEPTION 'service accounts or their audit records exist; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP TABLE authz.service_account_capability_grants;
DROP TABLE authz.service_accounts;
DROP FUNCTION authz.set_service_account_updated_at();

ALTER TABLE public.audit_logs
  DROP COLUMN acted_by_agent,
  DROP COLUMN token_id,
  DROP COLUMN human_owner_id;

SELECT pg_notify('pgrst', 'reload schema');

COMMIT;
